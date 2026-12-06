import json
from pathlib import Path

REGIONS = tuple(json.loads((Path(__file__).resolve().parents[1] / "shared/regions.json").read_text(encoding="utf-8")))
REGION_SUFFIXES = tuple("" if region == REGIONS[0] else f"-{region.lower()}" for region in REGIONS)
