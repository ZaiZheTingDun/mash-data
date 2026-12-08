"""Gitee Release delivery for published asset patches."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from urllib.parse import urlencode

from .patch_mirror import PublishedPatch, UploadOutcome

REPOSITORY = "xiaotongx/mash-app"
API_ROOT = f"https://gitee.com/api/v5/repos/{REPOSITORY}"
DOWNLOAD_ROOT = f"https://gitee.com/{REPOSITORY}/releases/download"
PAGE_SIZE = 100


class GiteeAPIError(RuntimeError):
    def __init__(self, method: str, resource: str, status: int):
        self.status = status
        detail = f"HTTP {status}" if status else "transport or response failure"
        super().__init__(f"Gitee {method} {resource}: {detail}")

    @property
    def may_have_written(self) -> bool:
        return self.status in {0, 400, 409, 422} or self.status >= 500


class GiteeMirror:
    def __init__(self, token: str):
        if not token or any(char.isspace() for char in token):
            raise ValueError("Set GITEE_RELEASE_TOKEN to a Gitee token with Release write access")
        self.token = token

    def _request(self, method: str, resource: str, *args: str):
        result = subprocess.run(
            ["curl", "--disable", "--silent", "--show-error", "--proto", "=https",
             "--connect-timeout", "10", "--max-time", "90", "--request", method,
             "--header", "@-", "--write-out", "\n%{http_code}", *args, API_ROOT + resource],
            input=f"Authorization: Bearer {self.token}\nAccept: application/json\n",
            capture_output=True, text=True, encoding="utf-8", errors="replace", check=False,
        )
        body, _, code = result.stdout.rpartition("\n")
        status = int(code) if code.isdecimal() and not result.returncode else 0
        if not 200 <= status < 300:
            raise GiteeAPIError(method, resource, status)
        try:
            return json.loads(body)
        except ValueError as error:
            raise GiteeAPIError(method, resource, 0) from error

    @staticmethod
    def _tag(patch: PublishedPatch) -> str:
        return f"assets-v{patch.to_version}"

    def public_url(self, patch: PublishedPatch) -> str:
        return f"{DOWNLOAD_ROOT}/{self._tag(patch)}/{patch.filename}"

    @staticmethod
    def _release_id(release: object, tag: str) -> int:
        if not isinstance(release, dict) or release.get("tag_name") != tag:
            raise RuntimeError(f"Gitee Release response does not match {tag}")
        release_id = release.get("id")
        if type(release_id) is not int or release_id <= 0:
            raise RuntimeError(f"Gitee returned an invalid Release ID for {tag}")
        return release_id

    def _find_release(self, tag: str) -> int | None:
        try:
            release = self._request("GET", f"/releases/tags/{tag}")
        except GiteeAPIError as error:
            if error.status == 404:
                return None
            raise
        # Gitee can return HTTP 200 with JSON null for a missing Release.
        if release is None:
            return None
        return self._release_id(release, tag)

    def _create_release(self, tag: str) -> int:
        payload = {"tag_name": tag, "name": f"Mash Assets {tag.removeprefix('assets-')}",
                   "target_commitish": "main", "body": "Official Mash incremental asset patch."}
        try:
            release = self._request("POST", "/releases", "--json", json.dumps(payload))
        except GiteeAPIError as error:
            if error.may_have_written:
                release_id = self._find_release(tag)
                if release_id is not None:
                    return release_id
            raise
        return self._release_id(release, tag)

    def _has_attachment(self, release_id: int, filename: str) -> bool:
        matches = 0
        for page in range(1, 101):
            query = urlencode({"page": page, "per_page": PAGE_SIZE})
            files = self._request("GET", f"/releases/{release_id}/attach_files?{query}")
            if not isinstance(files, list) or not all(isinstance(item, dict) and isinstance(item.get("name"), str)
                                                      for item in files):
                raise RuntimeError(f"Gitee returned an invalid attachment list for Release {release_id}")
            matches += sum(item["name"] == filename for item in files)
            if matches > 1:
                raise RuntimeError(f"Gitee Release {release_id} has multiple attachments named {filename}")
            if len(files) < PAGE_SIZE:
                return matches == 1
        raise RuntimeError(f"Gitee attachment list did not finish for Release {release_id}")

    def exists(self, patch: PublishedPatch) -> bool:
        release_id = self._find_release(self._tag(patch))
        return release_id is not None and self._has_attachment(release_id, patch.filename)

    def upload_if_missing(self, patch: PublishedPatch, source: Path) -> UploadOutcome:
        tag = self._tag(patch)
        release_id = self._find_release(tag)
        if release_id is None:
            release_id = self._create_release(tag)
        if self._has_attachment(release_id, patch.filename):
            return UploadOutcome.REUSED
        try:
            self._request("POST", f"/releases/{release_id}/attach_files",
                          "--form", f"file=@{source};type=application/zip")
        except GiteeAPIError as error:
            if not error.may_have_written or not self._has_attachment(release_id, patch.filename):
                raise
            return UploadOutcome.UNCONFIRMED
        return UploadOutcome.UPLOADED
