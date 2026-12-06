import { REGIONS, readRegions, regionRecord, regionSuffix } from "../../shared/regions.ts";
import { requireDataRoot } from "../../shared/data-paths.ts";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { compactCraftEssence, craftEssenceSummary, validateEventIndex, validateRawCraftEssence, type CompactCraftEssence, type CraftEssenceSummary } from "./compact-ce.js";
import { craftEssencePaths } from "./ce-cache.js";
import { fileExists, readJson, writeJsonAtomic } from "./fs-utils.js";
import { CES_DIR, CRAFT_ESSENCES_FILE, EVENT_INDEX_FILES } from "./paths.js";
import type { BasicEvent, Region } from "./types.js";

export interface CombinedCraftEssence {
  id: number;
  collectionNo: number;
  name: string;
  name_cn: string | null;
  rarity: number;
  cost?: number;
  flag: string | null;
  flags: string[];
  /** null means that region has no full response; [] means no evidence in its raw. */
  regions: Record<Region, CraftEssenceSummary | null>;
}

/** Keys and CE arrays use Atlas internal IDs, never collection numbers. */
export function buildCraftEssenceOwnerIndex(ces: CombinedCraftEssence[], region: Region) {
  const index = new Map<number, { bondEquipIds: number[]; valentineEquipIds: number[] }>();
  for (const ce of ces) {
    const data = ce.regions[region];
    if (!data) continue;
    for (const [field, key] of [["bondEquipOwner", "bondEquipIds"], ["valentineEquipOwner", "valentineEquipIds"]] as const) {
      const owner = data[field];
      if (owner === null) continue;
      const entry = index.get(owner) ?? { bondEquipIds: [], valentineEquipIds: [] };
      if (!entry[key].includes(ce.id)) entry[key].push(ce.id);
      index.set(owner, entry);
    }
  }
  for (const entry of index.values()) {
    entry.bondEquipIds.sort((a, b) => a - b);
    entry.valentineEquipIds.sort((a, b) => a - b);
  }
  return index;
}

export interface CombineCraftEssencesOptions {
  cesDir?: string;
  output?: string;
  eventIndexFiles?: Record<Region, string>;
}

export async function combineCraftEssences(options: CombineCraftEssencesOptions = {}): Promise<CombinedCraftEssence[]> {
  const cesDir = options.cesDir ?? CES_DIR;
  const output = options.output ?? CRAFT_ESSENCES_FILE;
  const eventFiles = options.eventIndexFiles ?? EVENT_INDEX_FILES;
  const events = await readRegions(async region => {
    const value = await readJson<unknown>(eventFiles[region]);
    validateEventIndex(value);
    return value;
  });
  const dirs = (await readdir(cesDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
    .map((entry) => entry.name).sort((a, b) => Number(a) - Number(b));
  const grouped = new Map<number, Partial<Record<Region, CompactCraftEssence>>>();
  for (const dir of dirs) {
    let found = false;
    for (const region of REGIONS) {
      const paths = craftEssencePaths(region, Number(dir), cesDir);
      if (!(await fileExists(paths.raw))) {
        if (await fileExists(paths.compact)) throw new Error(`[${region} ce ${dir}] Missing full raw cache; run start:ces to migrate basic JSON`);
        continue;
      }
      found = true;
      const raw = await readJson<unknown>(paths.raw);
      validateRawCraftEssence(raw, Number(dir));
      const ce = compactCraftEssence(raw, events[region]);
      const rows = grouped.get(ce.id) ?? {};
      if (rows[region]) throw new Error(`[${region} ce ${dir}] Duplicate Atlas ID ${ce.id}`);
      rows[region] = ce;
      grouped.set(ce.id, rows);
      await writeJsonAtomic(paths.compact, ce);
    }
    if (!found) throw new Error(`[ce ${dir}] Missing full raw cache`);
  }
  const craftEssences = [...grouped.values()].map((rows): CombinedCraftEssence => {
    const ce = REGIONS.map(region => rows[region]).find(row => row !== undefined)!;
    const localizations = Object.fromEntries(REGIONS.flatMap(region => {
      const suffix = regionSuffix(region, "_");
      if (!suffix) return [];
      const row = rows[region];
      return [
        [`name${suffix}`, row?.name ?? null],
        ...(row && row.collectionNo !== ce.collectionNo ? [[`collectionNo${region}`, row.collectionNo]] : []),
      ];
    }));
    return {
      id: ce.id, collectionNo: ce.collectionNo, name: ce.name,
      name_cn: rows.CN?.name ?? null, ...localizations,
      rarity: ce.rarity, cost: ce.cost, flag: ce.flag ?? null, flags: ce.flags,
      regions: regionRecord(region => rows[region] ? craftEssenceSummary(rows[region]) : null),
    };
  }).sort((a, b) => a.collectionNo - b.collectionNo || a.id - b.id);
  if (craftEssences.length === 0) throw new Error("No craft essences to combine");
  await writeJsonAtomic(output, craftEssences, { arrayItemPerLine: true });
  console.log(`Combined craft essences. written=${craftEssences.length} output=${output}`);
  return craftEssences;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  requireDataRoot();
  combineCraftEssences().catch((error) => { console.error(error); process.exit(1); });
}
