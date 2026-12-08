from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from assets_release import patch_mirror


ZIP = b"PK\x03\x04original patch bytes"
ROUTE = {"from": 21, "to": 23, "file": "patches/v21-to-v23.zip",
         "size": len(ZIP), "sha256": hashlib.sha256(ZIP).hexdigest()}


class PublishedPatchTests(unittest.TestCase):
    def setUp(self):
        self.manifests = {
            "latest.json": {"latest": 24, "manifest": "manifests/manifest-v24.json"},
            "manifests/manifest-v24.json": {"latest": 24, "patches": [ROUTE.copy()]},
            "manifests/manifest-v23.json": {"latest": 23, "patches": [ROUTE.copy()]},
        }
        self.store = Mock(spec=patch_mirror.R2Store)
        self.store.read_json.side_effect = lambda key: (self.manifests[key], '"test-etag"')

    def test_selects_historical_target_using_official_version_pair(self):
        found = patch_mirror.read_published_patch(23, self.store)
        self.assertEqual((found.from_version, found.to_version, found.file, found.size, found.sha256),
                         (21, 23, ROUTE["file"], ROUTE["size"], ROUTE["sha256"]))

    def test_versioned_manifest_is_not_proof_of_publication(self):
        self.manifests["manifests/manifest-v24.json"]["patches"].clear()
        with self.assertRaises(patch_mirror.PatchNotPublished):
            patch_mirror.read_published_patch(23, self.store)
        self.assertNotIn("manifests/manifest-v23.json", [call.args[0] for call in self.store.read_json.call_args_list])

    def test_rejects_future_version_before_fetching_its_manifest(self):
        with self.assertRaises(patch_mirror.PatchNotPublished):
            patch_mirror.read_published_patch(25, self.store)
        self.store.read_json.assert_called_once_with("latest.json")

    def test_rejects_ambiguous_patch_record(self):
        self.manifests["manifests/manifest-v23.json"]["patches"].append(ROUTE.copy())
        with self.assertRaisesRegex(ValueError, "Multiple patch records"):
            patch_mirror.read_published_patch(23, self.store)

    def test_rejects_mismatched_metadata(self):
        self.manifests["manifests/manifest-v23.json"]["patches"][0]["size"] += 1
        with self.assertRaisesRegex(ValueError, "disagrees"):
            patch_mirror.read_published_patch(23, self.store)

    def test_rejects_noncanonical_patch_paths(self):
        self.manifests["manifests/manifest-v24.json"]["patches"][0]["file"] = "base/v23/base.zip"
        with self.assertRaisesRegex(ValueError, "Invalid patch path"):
            patch_mirror.read_published_patch(23, self.store)


class FakeMirror:
    def __init__(self):
        self.payload = None
        self.uploads = 0

    def public_url(self, patch):
        return "https://mirror.example/" + patch.filename

    def exists(self, patch):
        return self.payload is not None

    def upload_if_missing(self, patch, source):
        if self.exists(patch):
            raise AssertionError("Existing mirror must not be overwritten")
        self.uploads += 1
        self.payload = source.read_bytes()
        return patch_mirror.UploadOutcome.UPLOADED


class SyncPatchTests(unittest.TestCase):
    def setUp(self):
        self.route = patch_mirror.PublishedPatch(21, 23, ROUTE["file"], ROUTE["size"], ROUTE["sha256"])
        self.mirror = FakeMirror()
        self.origin = ZIP
        self.downloads = []
        self.missing_reads = 0
        self.store = Mock(spec=patch_mirror.R2Store)
        self.store.download.side_effect = lambda key, target: target.write_bytes(self.origin)
        self.enterContext(patch.object(patch_mirror, "read_published_patch", return_value=self.route))
        self.enterContext(patch.object(patch_mirror, "download_public", side_effect=self.download))
        self.enterContext(patch.object(patch_mirror.time, "sleep"))

    def download(self, url, target):
        self.downloads.append(url)
        self.assertEqual(url, self.mirror.public_url(self.route))
        if self.missing_reads:
            self.missing_reads -= 1
            raise patch_mirror.PublicDownloadError("HTTP 404")
        target.write_bytes(self.mirror.payload)

    def test_bad_source_size_or_hash_never_reaches_mirror(self):
        for bad_zip in (ZIP + b"!", ZIP[:-1] + b"!"):
            with self.subTest(bad_zip=bad_zip):
                self.origin = bad_zip
                with patch.object(self.mirror, "exists", side_effect=AssertionError("Mirror called")):
                    with self.assertRaisesRegex(ValueError, "size/SHA-256 mismatch"):
                        patch_mirror.sync_patch(23, self.mirror, self.store)
                self.assertEqual(self.mirror.uploads, 0)

    def test_denied_r2_download_does_not_fall_back_to_public_http(self):
        self.store.download.side_effect = RuntimeError("R2 get-object failed: AccessDenied")
        with self.assertRaisesRegex(RuntimeError, "AccessDenied"):
            patch_mirror.sync_patch(23, self.mirror, self.store)
        self.assertEqual(self.downloads, [])
        self.assertEqual(self.mirror.uploads, 0)

    def test_upload_uses_source_bytes_and_checks_public_url(self):
        result = patch_mirror.sync_patch(23, self.mirror, self.store)
        self.assertIs(result.outcome, patch_mirror.UploadOutcome.UPLOADED)
        self.assertEqual(self.mirror.payload, ZIP)
        self.assertEqual(self.store.download.call_args.args[0], self.route.file)
        self.assertEqual(self.downloads, [result.url])

    def test_reuses_an_identical_public_file(self):
        self.mirror.payload = ZIP
        result = patch_mirror.sync_patch(23, self.mirror, self.store)
        self.assertIs(result.outcome, patch_mirror.UploadOutcome.REUSED)
        self.assertEqual(self.mirror.uploads, 0)
        self.assertEqual(self.downloads[-1], result.url)

    def test_conflict_leaves_existing_file_intact(self):
        self.mirror.payload = ZIP[:-1] + b"!"
        with self.assertRaises(patch_mirror.MirrorConflict):
            patch_mirror.sync_patch(23, self.mirror, self.store)
        self.assertEqual(self.mirror.payload, ZIP[:-1] + b"!")
        self.assertEqual(self.mirror.uploads, 0)

    def test_retries_missing_public_file_after_upload(self):
        self.missing_reads = 1
        result = patch_mirror.sync_patch(23, self.mirror, self.store)
        self.assertEqual(self.downloads.count(result.url), 2)
        self.assertEqual(self.mirror.uploads, 1)

    def test_inaccessible_existing_file_is_not_missing(self):
        self.mirror.payload = ZIP
        self.missing_reads = 4
        with self.assertRaisesRegex(patch_mirror.PublicDownloadError, "Mirror readback failed"):
            patch_mirror.sync_patch(23, self.mirror, self.store)
        self.assertEqual(self.mirror.uploads, 0)

    def test_wrong_bytes_after_upload_do_not_report_success(self):
        def altered_upload(patch, source):
            self.mirror.payload = source.read_bytes() + b"!"
            return patch_mirror.UploadOutcome.UPLOADED

        self.mirror.upload_if_missing = altered_upload
        with self.assertRaisesRegex(patch_mirror.PublicDownloadError, "Mirror readback failed"):
            patch_mirror.sync_patch(23, self.mirror, self.store)


class R2SyncTests(unittest.TestCase):
    def test_reads_published_chain_and_zip_through_r2_api_before_public_mirror_readback(self):
        mirror = FakeMirror()
        objects = {
            "latest.json": json.dumps({"latest": 24, "manifest": "manifests/manifest-v24.json"}).encode(),
            "manifests/manifest-v24.json": json.dumps({"latest": 24, "patches": [ROUTE]}).encode(),
            "manifests/manifest-v23.json": json.dumps({"latest": 23, "patches": [ROUTE]}).encode(),
            ROUTE["file"]: ZIP,
        }
        calls = []

        def run(command, **options):
            if command[0] == "aws":
                self.assertEqual(command[1:8], ["--endpoint-url", "https://r2.example", "s3api",
                                                "get-object", "--bucket", "official", "--key"])
                self.assertTrue(command[8].startswith("mash/assets/"))
                key = command[8].removeprefix("mash/assets/")
                Path(command[9]).write_bytes(objects[key])
                calls.append(key)
                return subprocess.CompletedProcess(command, 0, '{"ETag": "test"}', "")
            self.assertEqual(command[0], "curl")
            calls.append(command[-1])
            Path(command[command.index("--output") + 1]).write_bytes(mirror.payload)
            return subprocess.CompletedProcess(command, 0, "200\napplication/zip", "")

        with patch.dict(os.environ, R2_ENDPOINT="https://r2.example", R2_BUCKET="official", AWS_PROFILE="",
                        R2_PREFIX="mash", ASSETS_PREFIX="assets"), patch.object(subprocess, "run", side_effect=run):
            result = patch_mirror.sync_patch(23, mirror, patch_mirror.R2Store())
        self.assertEqual(calls, [*objects, result.url])
        self.assertEqual(result.url, "https://mirror.example/v21-to-v23.zip")
        self.assertEqual(mirror.payload, ZIP)


class PublicDownloadTests(unittest.TestCase):
    @patch.object(patch_mirror.subprocess, "run")
    def test_curl_does_not_load_credentials_or_forward_them(self, run):
        run.return_value = subprocess.CompletedProcess([], 0, "200\napplication/zip", "")
        patch_mirror.download_public("https://mirror.example/file.zip", Path("file.zip"))
        command = run.call_args.args[0]
        self.assertEqual(command[:2], ["curl", "--disable"])
        self.assertIn("--location", command)
        for option in ("--netrc", "--user", "--header", "--cookie", "--location-trusted"):
            self.assertNotIn(option, command)

    @patch.object(patch_mirror.subprocess, "run")
    def test_html_is_a_download_failure(self, run):
        run.return_value = subprocess.CompletedProcess([], 0, "200\ntext/html; charset=utf-8", "")
        with self.assertRaisesRegex(patch_mirror.PublicDownloadError, "received HTML"):
            patch_mirror.download_public("https://mirror.example/file.zip", Path("file.zip"))
