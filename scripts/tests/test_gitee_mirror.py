from __future__ import annotations

import json
import subprocess
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from test_patch_mirror import ROUTE, ZIP

from assets_release import gitee_mirror, patch_mirror


TAG = "assets-v23"
RELEASE = {"id": 123, "tag_name": TAG}
RELEASE_LOOKUP = f"/releases/tags/{TAG}"
ATTACHMENTS = "/releases/123/attach_files"
PUBLIC_URL = "https://gitee.com/xiaotongx/mash-app/releases/download/assets-v23/v21-to-v23.zip"


class GiteeMirrorTests(unittest.TestCase):
    def setUp(self):
        self.mirror = gitee_mirror.GiteeMirror("test-secret")
        self.route = patch_mirror.PublishedPatch(21, 23, ROUTE["file"], ROUTE["size"], ROUTE["sha256"])
        self.store = Mock(spec=patch_mirror.R2Store)
        self.store.download.side_effect = lambda key, target: target.write_bytes(ZIP)
        self.release = None
        self.payload = None
        self.calls = []
        self.uncertain_upload = False
        self.uncertain_create = False
        self.public_time = 0
        self.public_ready_after = 0
        self.lookup_status = 404
        self.lookup_body = None
        self.enterContext(patch.object(gitee_mirror.subprocess, "run", side_effect=self.api))
        self.enterContext(patch.object(patch_mirror, "read_published_patch", return_value=self.route))
        self.enterContext(patch.object(patch_mirror, "download_public", side_effect=self.download))
        self.enterContext(patch.object(patch_mirror.time, "sleep", side_effect=self.advance_time))

    def api(self, command, **options):
        method = command[command.index("--request") + 1]
        url = command[-1]
        resource = url.removeprefix(gitee_mirror.API_ROOT)
        self.assertNotIn("test-secret", " ".join(command))
        self.assertNotIn("--location", command)
        self.assertIn("Authorization: Bearer test-secret\n", options["input"])
        self.calls.append((method, resource))
        if (method, resource) == ("GET", RELEASE_LOOKUP):
            status, body = (200, self.release) if self.release else (self.lookup_status, self.lookup_body)
        elif (method, resource) == ("POST", "/releases"):
            payload = json.loads(command[command.index("--json") + 1])
            self.assertEqual(payload["tag_name"], TAG)
            self.assertEqual(payload["target_commitish"], "main")
            self.release = RELEASE
            status, body = (409, {}) if self.uncertain_create else (201, RELEASE)
        elif method == "GET" and resource.startswith(ATTACHMENTS + "?"):
            self.assertIsNotNone(self.release)
            status, body = 200, [{"name": self.route.filename}] if self.payload is not None else []
        elif (method, resource) == ("POST", ATTACHMENTS):
            self.assertIsNone(self.payload)
            form = command[command.index("--form") + 1]
            self.assertTrue(form.startswith("file=@"))
            path = Path(form.removeprefix("file=@").removesuffix(";type=application/zip"))
            self.assertEqual(path.name, self.route.filename)
            self.payload = path.read_bytes()
            if self.uncertain_upload:
                return subprocess.CompletedProcess(command, 28, "\n000", "timed out")
            status, body = 201, {"name": path.name}
        else:
            self.fail(f"Unexpected API call {method} {resource}")
        return subprocess.CompletedProcess(command, 0, f"{json.dumps(body)}\n{status}", "")

    def download(self, url, target):
        self.assertEqual(url, PUBLIC_URL)
        if self.public_time < self.public_ready_after:
            raise patch_mirror.PublicDownloadError("HTTP 404")
        target.write_bytes(self.payload)

    def advance_time(self, seconds):
        self.public_time += seconds

    def writes(self):
        return [call for call in self.calls if call[0] != "GET"]

    def test_creates_release_uploads_and_verifies_exact_public_url(self):
        for status in (200, 404):
            with self.subTest(status=status):
                self.lookup_status = status
                self.release = None
                self.payload = None
                self.calls.clear()
                result = patch_mirror.sync_patch(23, self.mirror, self.store)
                self.assertIs(result.outcome, patch_mirror.UploadOutcome.UPLOADED)
                self.assertEqual(result.url, PUBLIC_URL)
                self.assertEqual(self.payload, ZIP)
                self.assertEqual(self.writes(), [("POST", "/releases"), ("POST", ATTACHMENTS)])

    def test_invalid_release_response_does_not_trigger_creation(self):
        self.lookup_status = 200
        for body in ({}, {"tag_name": "other-tag", "id": 123}):
            with self.subTest(body=body):
                self.lookup_body = body
                with self.assertRaisesRegex(RuntimeError, f"Gitee Release response does not match {TAG}"):
                    patch_mirror.sync_patch(23, self.mirror, self.store)
                self.assertEqual(self.writes(), [])

    def test_missing_attachment_is_added_and_rerun_reuses_it(self):
        self.release = RELEASE
        uploaded = patch_mirror.sync_patch(23, self.mirror, self.store)
        reused = patch_mirror.sync_patch(23, self.mirror, self.store)
        self.assertIs(uploaded.outcome, patch_mirror.UploadOutcome.UPLOADED)
        self.assertIs(reused.outcome, patch_mirror.UploadOutcome.REUSED)
        self.assertEqual(self.writes(), [("POST", ATTACHMENTS)])

    def test_conflicting_attachment_is_preserved(self):
        self.release = RELEASE
        self.payload = ZIP + b"!"
        with self.assertRaises(patch_mirror.MirrorConflict):
            patch_mirror.sync_patch(23, self.mirror, self.store)
        self.assertEqual(self.payload, ZIP + b"!")
        self.assertEqual(self.writes(), [])

    def test_reconciles_uncertain_create_and_upload_without_retrying_writes(self):
        self.uncertain_create = True
        self.uncertain_upload = True
        self.public_ready_after = 10
        result = patch_mirror.sync_patch(23, self.mirror, self.store)
        self.assertIs(result.outcome, patch_mirror.UploadOutcome.UNCONFIRMED)
        self.assertEqual(result.url, PUBLIC_URL)
        self.assertEqual(self.payload, ZIP)
        self.assertEqual(self.writes(), [("POST", "/releases"), ("POST", ATTACHMENTS)])

    def test_conflicting_readback_after_uncertain_upload_fails_without_retrying_writes(self):
        self.release = RELEASE
        self.uncertain_upload = True

        def conflicting_readback(url, target):
            self.download(url, target)
            if url == PUBLIC_URL:
                target.write_bytes(ZIP + b"!")

        with patch.object(patch_mirror, "download_public", side_effect=conflicting_readback):
            with self.assertRaises(patch_mirror.MirrorConflict):
                patch_mirror.sync_patch(23, self.mirror, self.store)
        self.assertEqual(self.writes(), [("POST", ATTACHMENTS)])

    def test_forbidden_api_lookup_is_not_treated_as_missing(self):
        self.lookup_status = 403
        with self.assertRaisesRegex(gitee_mirror.GiteeAPIError, "HTTP 403"):
            patch_mirror.sync_patch(23, self.mirror, self.store)
        self.assertEqual(self.writes(), [])

    def test_duplicate_name_across_pages_stops_the_sync(self):
        with patch.object(gitee_mirror, "PAGE_SIZE", 2), patch.object(self.mirror, "_request") as request:
            request.side_effect = [RELEASE, [{"name": "unrelated.zip"}, {"name": self.route.filename}],
                                   [{"name": self.route.filename}]]
            with self.assertRaisesRegex(RuntimeError, "multiple attachments"):
                self.mirror.exists(self.route)
            self.assertEqual(request.call_args.args, ("GET", ATTACHMENTS + "?page=2&per_page=2"))
