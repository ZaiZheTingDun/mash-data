"""Validate a regional command code catalog and its PNG snapshot."""
from __future__ import annotations

import json
import sys
from pathlib import Path

from PIL import Image


from regions import REGIONS as ATLAS_REGIONS


REGIONS = tuple(region.lower() for region in ATLAS_REGIONS)


def validate_command_codes(assets: Path, region: str) -> None:
    catalog = assets / "catalogs" / f"command-codes-{region}.json"
    icons = assets / "icons" / "command-codes" / region
    if not catalog.exists() and not catalog.is_symlink() and not icons.exists() and not icons.is_symlink():
        return
    if (catalog.is_symlink() or not catalog.is_file()
            or icons.is_symlink() or not icons.is_dir()
            or not catalog.resolve().is_relative_to(assets.resolve())
            or not icons.resolve().is_relative_to(assets.resolve())):
        raise ValueError(f"{region} command codes require both a regular catalog and an icon directory")
    records = json.loads(catalog.read_text(encoding="utf-8"))
    if not isinstance(records, list) or not records:
        raise ValueError(f"{region} command code catalog must contain a nonempty array")

    previous_id = 0
    expected = set()
    for record in records:
        if (not isinstance(record, dict) or set(record) != {"id", "collectionNo", "name"}
                or type(record["id"]) is not int or type(record["collectionNo"]) is not int
                or record["collectionNo"] <= 0 or not isinstance(record["name"], str)
                or not record["name"].strip()):
            raise ValueError(f"{region} invalid command code catalog entry: {record!r}")
        if record["id"] <= previous_id:
            raise ValueError(f"{region} command code IDs must be positive, unique and sorted: {record['id']}")
        previous_id = record["id"]
        expected.add(f"{previous_id}.png")

    actual = {path.name for path in icons.iterdir() if path.name != ".DS_Store"}
    if actual != expected:
        raise ValueError(f"{region} command code icons do not match catalog: "
                         f"missing={sorted(expected - actual)}, extra={sorted(actual - expected)}")
    for name in sorted(expected):
        path = icons / name
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"command code icon must be a regular file: {path}")
        try:
            with Image.open(path) as image:
                if image.format != "PNG":
                    raise ValueError("expected PNG")
                image.verify()
            with Image.open(path) as image:
                image.load()
                if "A" not in image.getbands() and "transparency" not in image.info:
                    raise ValueError("PNG has no transparency channel or tRNS")
        except (OSError, ValueError, SyntaxError) as error:
            raise ValueError(f"invalid command code icon {path}: {error}") from error


if __name__ == "__main__":
    assets, region = sys.argv[1:]
    if region not in REGIONS:
        raise ValueError(f"unknown command code region: {region}")
    validate_command_codes(Path(assets), region)
