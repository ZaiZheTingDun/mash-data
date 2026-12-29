import { regionSuffix } from "../../shared/regions.ts";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { fetchCraftEssence } from "./api.js";
import { compactCraftEssence, validateRawCraftEssence, type CompactCraftEssence } from "./compact-ce.js";
import { downloadFile, fileExists, readJson, writeJsonAtomic } from "./fs-utils.js";
import { CES_DIR } from "./paths.js";
import type { BasicEvent, NiceEquip, Region } from "./types.js";

export function craftEssencePaths(region: Region, collectionNo: number, cesDir = CES_DIR) {
  const stem = `craft-essence${regionSuffix(region)}`;
  const dir = join(cesDir, String(collectionNo));
  return { compact: join(dir, `${stem}.json`), raw: join(dir, `${stem}-raw.json`) };
}

export interface LoadCraftEssenceOptions {
  cesDir?: string;
  forceRefresh?: boolean;
  expectedId?: number;
  events?: BasicEvent[];
  fetcher?: (region: Region, id: number) => Promise<NiceEquip>;
}

export async function loadOrFetchCraftEssence(
  region: Region,
  collectionNo: number,
  options: LoadCraftEssenceOptions = {},
): Promise<{ data: CompactCraftEssence; raw: NiceEquip; refreshed: boolean }> {
  const paths = craftEssencePaths(region, collectionNo, options.cesDir);
  let raw: NiceEquip | undefined;
  if (!options.forceRefresh && await fileExists(paths.raw)) {
    try {
      const cached = await readJson<unknown>(paths.raw);
      validateRawCraftEssence(cached, collectionNo);
      raw = cached;
    } catch (error) {
      console.warn(`[${region} ce ${collectionNo}] Invalid raw cache; refetching:`, error);
    }
  }
  const refreshed = raw === undefined;
  raw ??= await (options.fetcher ?? fetchCraftEssence)(region, collectionNo);
  validateRawCraftEssence(raw, collectionNo);
  if (options.expectedId !== undefined && raw.id !== options.expectedId) {
    throw new Error(`CE ID mismatch: expected ${options.expectedId}, got ${raw.id}`);
  }
  const data = compactCraftEssence(raw, options.events);
  if (refreshed) await writeJsonAtomic(paths.raw, raw);
  // Re-project even a valid compact cache so extractor and event-name changes apply.
  await writeJsonAtomic(paths.compact, data);
  return { data, raw, refreshed };
}

export async function downloadCraftEssenceImages(
  { data, raw }: { data: CompactCraftEssence; raw: NiceEquip },
  options: { cesDir?: string; downloader?: (url: string, destination: string) => Promise<void> } = {},
): Promise<number> {
  const dir = join(options.cesDir ?? CES_DIR, String(data.collectionNo));
  const male = raw.script?.maleImage;
  // The alternate artwork uses a separate equip ID (9310450 for CE 2401).
  const maleFace = Object.values(male?.equipFace?.equip ?? male?.faces?.equip ?? {})
    .find(url => typeof url === "string" && url.length > 0)?.replace("/Faces/", "/EquipFaces/");
  const images = [
    ["card_ce.png", data.face],
    ["card_ce_male.png", maleFace === data.face ? undefined : maleFace],
  ] as const;

  let downloaded = 0;
  for (const [filename, url] of images) {
    if (!url) continue;
    const destination = join(dir, filename);
    if (await fileExists(destination)) continue;
    try {
      await (options.downloader ?? downloadFile)(url, destination);
    } catch (error) {
      // A partial download would otherwise suppress the next attempt.
      await unlink(destination).catch(() => undefined);
      throw error;
    }
    downloaded++;
  }
  return downloaded;
}
