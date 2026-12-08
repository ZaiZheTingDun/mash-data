#!/usr/bin/env python3
"""Synchronize one already published asset patch to Gitee."""

import argparse
import os
import re
import sys
from pathlib import Path

from assets_release.gitee_mirror import GiteeMirror
from assets_release.patch_mirror import sync_patch
from assets_release.r2 import R2Store


def summarize(message: str) -> None:
    if path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(path).open("a", encoding="utf-8") as summary:
            summary.write(message + "\n")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target-version", required=True)
    args = parser.parse_args()
    if re.fullmatch(r"[1-9][0-9]*", args.target_version) is None:
        parser.error("--target-version must be a positive integer without a prefix or leading zeros")
    version = int(args.target_version)

    try:
        missing = [name for name in ("R2_ENDPOINT", "R2_BUCKET") if not os.environ.get(name)]
        if missing:
            raise ValueError(f"Set {', '.join(missing)} for the R2 release source")
        mirror = GiteeMirror(os.environ.pop("GITEE_RELEASE_TOKEN", ""))
        result = sync_patch(version, mirror, R2Store())
    except (OSError, ValueError, RuntimeError) as error:
        print(f"Gitee sync for v{version} failed: {error}", file=sys.stderr)
        summarize(f"Gitee sync for R2 target v{version}: failed. See the job log and retry via "
                  f"**Sync assets patch to Gitee** with `target_version={version}`.")
        return 1

    patch = result.patch
    message = f"Gitee sync v{patch.from_version} → v{patch.to_version}: {result.outcome.value} and verified {result.url}"
    print(message)
    summarize(message)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
