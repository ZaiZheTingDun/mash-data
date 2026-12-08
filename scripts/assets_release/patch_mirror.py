"""Read and mirror the original ZIPs from the public R2 release chain."""

from __future__ import annotations

import json
import re
import subprocess
import tempfile
import time
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import Protocol

from .r2 import verify_file

PUBLIC_ASSETS_URL = "https://mash.xiaotongx.com/mash/assets/"


class PublicDownloadError(RuntimeError):
    pass


class PatchNotPublished(ValueError):
    pass


class MirrorConflict(RuntimeError):
    pass


class UploadOutcome(Enum):
    REUSED = "reused"
    UPLOADED = "uploaded"
    UNCONFIRMED = "reconciled"


@dataclass(frozen=True)
class PublishedPatch:
    from_version: int
    to_version: int
    file: str
    size: int
    sha256: str

    @property
    def filename(self) -> str:
        return Path(self.file).name

    @property
    def integrity(self) -> dict:
        return {"size": self.size, "sha256": self.sha256}


class PatchMirror(Protocol):
    def public_url(self, patch: PublishedPatch) -> str: ...

    def exists(self, patch: PublishedPatch) -> bool: ...

    def upload_if_missing(self, patch: PublishedPatch, source: Path) -> UploadOutcome: ...


@dataclass(frozen=True)
class SyncResult:
    patch: PublishedPatch
    url: str
    outcome: UploadOutcome


def download_public(url: str, target: Path) -> None:
    result = subprocess.run(
        ["curl", "--disable", "--silent", "--show-error", "--fail", "--location",
         "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "10",
         "--max-time", "90", "--output", str(target), "--write-out", "%{http_code}\n%{content_type}", url],
        capture_output=True, text=True, check=False,
    )
    status, _, content_type = result.stdout.partition("\n")
    if result.returncode or status != "200":
        code = f"HTTP {status}" if status.isdecimal() and status != "000" else "no HTTP response"
        raise PublicDownloadError(f"{url}: {code} (curl exit {result.returncode})")
    if content_type.split(";", 1)[0].strip().lower() in {"text/html", "application/xhtml+xml"}:
        raise PublicDownloadError(f"{url}: expected a file, received HTML")


def read_public_json(url: str) -> dict:
    with tempfile.TemporaryDirectory(prefix="mash-mirror-manifest-") as temp:
        path = Path(temp) / "manifest.json"
        download_public(url, path)
        try:
            value = json.loads(path.read_bytes())
        except ValueError as error:
            raise ValueError(f"{url}: invalid JSON manifest") from error
        if not isinstance(value, dict):
            raise ValueError(f"{url}: expected a JSON manifest object")
        return value


def select_patch(manifest: dict, target_version: int) -> PublishedPatch:
    patches = manifest.get("patches")
    if not isinstance(patches, list) or not all(isinstance(patch, dict) for patch in patches):
        raise ValueError("Invalid release manifest patches")
    matches = [patch for patch in patches if patch.get("to") == target_version]
    if not matches:
        raise PatchNotPublished(f"No patch to v{target_version} in the release manifest")
    if len(matches) != 1:
        raise ValueError(f"Multiple patch records to v{target_version} in the release manifest")
    patch = matches[0]
    source, size, digest = patch.get("from"), patch.get("size"), patch.get("sha256")
    if type(patch["to"]) is not int or type(source) is not int or not 0 < source < target_version:
        raise ValueError(f"Invalid patch version pair for v{target_version}")
    file = f"patches/v{source}-to-v{target_version}.zip"
    if (patch.get("file") != file or type(size) is not int or size <= 0
            or not isinstance(digest, str) or re.fullmatch(r"[0-9a-f]{64}", digest) is None):
        raise ValueError(f"Invalid patch path or integrity metadata for v{target_version}")
    return PublishedPatch(source, target_version, file, size, digest)


def read_published_patch(target_version: int, root: str = PUBLIC_ASSETS_URL) -> PublishedPatch:
    if type(target_version) is not int or target_version <= 0:
        raise ValueError("Expected a positive target version")
    latest = read_public_json(root + "latest.json")
    current_version = latest.get("latest")
    current_path = f"manifests/manifest-v{current_version}.json"
    if type(current_version) is not int or current_version <= 0 or latest.get("manifest") != current_path:
        raise ValueError("Invalid public R2 release pointer")
    if target_version > current_version:
        raise PatchNotPublished(f"v{target_version} is beyond the latest public R2 release v{current_version}")
    current_manifest = read_public_json(root + current_path)
    if type(current_manifest.get("latest")) is not int or current_manifest["latest"] != current_version:
        raise ValueError("Public R2 release pointer and manifest disagree")
    published = select_patch(current_manifest, target_version)
    if target_version == current_version:
        return published
    versioned = read_public_json(root + f"manifests/manifest-v{target_version}.json")
    if type(versioned.get("latest")) is not int or versioned["latest"] != target_version:
        raise ValueError(f"Versioned release manifest does not describe v{target_version}")
    if select_patch(versioned, target_version) != published:
        raise ValueError(f"Versioned release manifest disagrees with the public R2 release chain for v{target_version}")
    return published


def wait_for_published_patch(target_version: int, root: str) -> PublishedPatch:
    for delay in (5, 15, 45):
        try:
            return read_published_patch(target_version, root)
        except PatchNotPublished:
            time.sleep(delay)
    return read_published_patch(target_version, root)


def verify_public_mirror(url: str, target: Path, patch: PublishedPatch, outcome: UploadOutcome) -> None:
    delays = (0, 2, 5) if outcome is UploadOutcome.REUSED else (0, 2, 5, 12)
    for delay in delays:
        if delay:
            time.sleep(delay)
        try:
            download_public(url, target)
        except PublicDownloadError as error:
            if delay == delays[-1]:
                raise PublicDownloadError(f"Mirror readback failed: {error}") from error
        else:
            break

    try:
        verify_file(target, patch.integrity)
    except ValueError as error:
        if outcome is UploadOutcome.UPLOADED:
            raise PublicDownloadError(f"Mirror readback failed: size/SHA-256 mismatch at {url}") from error
        raise MirrorConflict(f"Existing mirror file conflicts with the published ZIP at {url}") from error


def sync_patch(target_version: int, mirror: PatchMirror, root: str = PUBLIC_ASSETS_URL) -> SyncResult:
    patch = wait_for_published_patch(target_version, root)
    with tempfile.TemporaryDirectory(prefix="mash-patch-mirror-") as temp:
        source = Path(temp) / patch.filename
        download_public(root + patch.file, source)
        verify_file(source, patch.integrity)
        url = mirror.public_url(patch)
        outcome = UploadOutcome.REUSED if mirror.exists(patch) else mirror.upload_if_missing(patch, source)
        verify_public_mirror(url, Path(temp) / "readback.zip", patch, outcome)
    return SyncResult(patch, url, outcome)
