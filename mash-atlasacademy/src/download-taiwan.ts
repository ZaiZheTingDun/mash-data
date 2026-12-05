import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { requireDataRoot } from "../../shared/data-paths.ts";
import { buildServantVariants } from "./build-variants.js";
import { compactCraftEssence, craftEssenceSummary, validateEventIndex, validateRawCraftEssence } from "./compact-ce.js";
import { compactServant } from "./compact-servant.js";
import { readJson, writeJsonAtomic } from "./fs-utils.js";
import { type NiceServant } from "./types.js";

const API = "https://api.atlasacademy.io/export/TW/";
const DEFAULT_FILES = {
  servants: "nice_servant_lore.json",
  ces: "nice_equip_lore.json",
  events: "basic_event.json",
  items: "nice_item.json",
  mysticCodes: "nice_mystic_code.json",
} as const;

type Servant = NiceServant & Parameters<typeof buildServantVariants>[0] & {
  id: number;
  name: string;
  collectionNo: number;
  className: string;
  type: string;
  rarity: number;
  ascensionAdd?: {
    overWriteServantName?: {
      ascension?: Record<string, string>;
      costume?: Record<string, string>;
    };
  };
  profile?: { costume?: Record<string, { id?: number }> };
};

function validateIds<T extends { id: number; name: string }>(rows: T[], name: string): T[] {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error(`Empty TW ${name} export`);
  const seen = new Set<number>();
  for (const row of rows) {
    if (!Number.isSafeInteger(row?.id) || row.id <= 0 || !row.name?.trim() || seen.has(row.id)) {
      throw new Error(`Invalid or duplicate TW ${name} entry ${row?.id}`);
    }
    seen.add(row.id);
  }
  return rows.sort((a, b) => a.id - b.id);
}

function variantAliases(servant: Servant) {
  const aliases = new Map<string, Set<number>>();
  function add(name: string, id: number | undefined) {
    if (!name?.trim() || id === undefined || !Number.isSafeInteger(id) || id < 1) return;
    if (!aliases.has(name)) aliases.set(name, new Set());
    aliases.get(name)?.add(id);
  }
  const overwrites = servant.ascensionAdd?.overWriteServantName;
  for (const [limit, name] of Object.entries(overwrites?.ascension ?? {})) {
    const id = [1, 2, 2, 3, 4][Number(limit)];
    add(name, id);
  }
  const costumes = new Map(Object.entries(servant.profile?.costume ?? {}).map(
    ([portraitId, costume]) => [costume.id, Number(portraitId)],
  ));
  for (const [costume, name] of Object.entries(overwrites?.costume ?? {})) {
    add(name, costumes.get(Number(costume)));
  }
  return Array.from(aliases, ([nameTW, ids]) => ({ nameTW, ids: [...ids].sort((a, b) => a - b) }));
}

export async function writeTaiwanCatalogs(
  dest: string,
  readExport: <T>(key: keyof typeof DEFAULT_FILES) => Promise<T>,
): Promise<void> {
  const [rawServants, rawCes, events, items, mysticCodes] = await Promise.all([
    readExport<Servant[]>("servants"),
    readExport<unknown[]>("ces"),
    readExport<unknown>("events"),
    readExport<Array<{ id: number; name: string; icon: string }>>("items"),
    readExport<Array<{ id: number; name: string }>>("mysticCodes"),
  ]);
  validateEventIndex(events);
  const servants = validateIds(rawServants, "servants").filter(row => row.collectionNo > 0);
  const seenServants = new Set<number>();
  const variants = [];
  const servantSummaries = [];
  for (const servant of servants) {
    if (!Number.isSafeInteger(servant.collectionNo) || seenServants.has(servant.collectionNo)) {
      throw new Error(`Invalid or duplicate TW servant collection number ${servant.collectionNo}`);
    }
    seenServants.add(servant.collectionNo);
    const compact = compactServant(servant);
    const { id, collectionNo, name, className, type, rarity } = servant;
    servantSummaries.push({
      id, collectionNo, nameTW: name,
      className, type, rarity, noblePhantasms: compact.noblePhantasms,
      overWriteServantNames: variantAliases(servant),
    });
    variants.push(buildServantVariants(servant));
    await writeJsonAtomic(join(dest, "servants", `${collectionNo}.json`), compact);
  }
  const ceSummaries = [];
  const seenCes = new Set<number>();
  if (!Array.isArray(rawCes) || rawCes.length === 0) throw new Error("Empty TW craft essence export");
  for (const raw of rawCes) {
    const collectionNo = Number((raw as { collectionNo?: number } | null)?.collectionNo);
    validateRawCraftEssence(raw, collectionNo);
    if (seenCes.has(collectionNo)) throw new Error(`Duplicate TW craft essence ${collectionNo}`);
    seenCes.add(collectionNo);
    const ce = compactCraftEssence(raw, events);
    ceSummaries.push({
      id: ce.id, collectionNo: ce.collectionNo, name: ce.name, rarity: ce.rarity,
      flag: ce.flag, flags: ce.flags, regions: { TW: craftEssenceSummary(ce) },
    });
    await writeJsonAtomic(join(dest, "ces", `${collectionNo}.json`), ce);
  }
  for (const code of validateIds(mysticCodes, "mystic codes")) {
    await writeJsonAtomic(join(dest, "mystic-codes", `${code.id}.json`), code);
  }
  const summaryItems = validateIds(items, "items").map(({ id, name, icon }) => {
    const match = /\/Items\/([0-9]+\.png)$/.exec(icon);
    return { id, name, icon: match ? `icons/items/${match[1]}` : null };
  });
  await Promise.all([
    writeJsonAtomic(join(dest, "servants.json"), servantSummaries, { arrayItemPerLine: true }),
    writeJsonAtomic(join(dest, "servants_variants.json"), variants, { arrayItemPerLine: true }),
    writeJsonAtomic(join(dest, "craft_essences.json"), ceSummaries, { arrayItemPerLine: true }),
    writeJsonAtomic(join(dest, "events.json"), { events: events.map(({ id, startedAt, endedAt }) => ({ id, TW: { startedAt, endedAt } })) }),
    writeJsonAtomic(join(dest, "event_items.json"), { items: summaryItems }),
  ]);
  console.log(`TW catalogs: ${servants.length} servants, ${ceSummaries.length} craft essences, ${mysticCodes.length} mystic codes`);
}

async function download<T>(key: keyof typeof DEFAULT_FILES): Promise<T> {
  const url = new URL(DEFAULT_FILES[key], API);
  const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error(`TW ${key}: HTTP ${response.status}`);
  return await response.json() as T;
}

async function installTaiwanCatalogs(output: string, input?: string): Promise<void> {
  const parent = dirname(output);
  await mkdir(parent, { recursive: true });
  const state = join(dirname(dirname(parent)), "state");
  await mkdir(state, { recursive: true });
  const lock = join(state, ".update-tw-catalogs");
  await mkdir(lock);
  const staged = join(lock, "snapshot");
  const backup = join(lock, "previous");
  let hadPrevious = false;
  let keepRecovery = false;
  try {
    await writeTaiwanCatalogs(staged, input
      ? <T>(key: keyof typeof DEFAULT_FILES) => readJson<T>(join(input, `${key}.json`))
      : download,
    );
    try {
      await rename(output, backup);
      hadPrevious = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      await rename(staged, output);
    } catch (installError) {
      if (hadPrevious) {
        try {
          await rename(backup, output);
        } catch (restoreError) {
          keepRecovery = true;
          throw new AggregateError([installError, restoreError], `Previous TW catalogs are at ${backup}`);
        }
      }
      throw installError;
    }
  } finally {
    if (!keepRecovery) await rm(lock, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input] = process.argv.slice(2);
  const output = join(requireDataRoot(), "assets", "catalogs", "tw");
  await installTaiwanCatalogs(output, input ? resolve(input) : undefined);
}
