import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EVENT_ITEM_TYPES } from "../../shared/event-catalogs.ts";
import { formatResourceJson } from "../../shared/resource-json.ts";
import { requireDataRoot } from "../../shared/data-paths.ts";
import { buildServantVariants } from "./build-variants.js";
import { compactCraftEssence, craftEssenceSummary, validateEventIndex, validateRawCraftEssence } from "./compact-ce.js";
import { compactServant } from "./compact-servant.js";
import { readJson, writeJsonAtomic } from "./fs-utils.js";
import { type BasicEvent, type NiceServant } from "./types.js";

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

type Row = { id: number } & Record<string, unknown>;
type TaiwanSnapshot = {
  servants: Row[];
  ces: Row[];
  events: Row[];
  items: Row[];
  detailFiles: string[];
};

const SNAPSHOT = "state/atlas-catalogs-tw.json";
const VARIANTS = "assets/catalogs/servants_variants_tw.json";

async function readOptional<T>(path: string): Promise<T | undefined> {
  try {
    return await readJson<T>(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function stageTaiwanData(
  stage: string,
  readExport: <T>(key: keyof typeof DEFAULT_FILES) => Promise<T>,
): Promise<TaiwanSnapshot> {
  const [rawServants, rawCes, events, items, mysticCodes] = await Promise.all([
    readExport<Servant[]>("servants"),
    readExport<unknown[]>("ces"),
    readExport<unknown>("events"),
    readExport<Array<Row & { name: string; icon: string }>>("items"),
    readExport<Array<{ id: number; name: string }>>("mysticCodes"),
  ]);
  validateEventIndex(events);
  const eventRows = validateIds(events as Array<BasicEvent & { name: string }>, "events").map(event => {
    const { id, name, type, warIds, noticeAt, startedAt, endedAt, finishedAt } = event;
    if (!type || !Array.isArray(warIds) || ![noticeAt, startedAt, endedAt, finishedAt]
      .every(time => typeof time === "number" && Number.isSafeInteger(time) && time >= 0)
      || Number(startedAt) > Number(endedAt)) {
      throw new Error("Invalid TW event schedule for " + id);
    }
    return { id, name, type, warIds, noticeAt, startedAt, endedAt, finishedAt };
  });
  const itemRows = validateIds(items, "items")
    .filter(({ type }) => (EVENT_ITEM_TYPES as readonly unknown[]).includes(type))
    .map(({ id, name, type, background, icon }) => {
      const match = /\/Items\/([0-9]+\.png)$/.exec(icon);
      if (typeof background !== "string" || !background || !match) {
        throw new Error("Invalid TW event item " + id);
      }
      return { id, name, type, background, iconTW: "icons/items/" + match[1] };
    });

  if (!itemRows.length) throw new Error("TW item index contains no event items");

  const detailFiles: string[] = [];
  async function writeDetail(relativePath: string, value: unknown) {
    await writeJsonAtomic(join(stage, relativePath), value);
    detailFiles.push(relativePath);
  }

  const servants = validateIds(rawServants, "servants").filter(row => row.collectionNo > 0);
  const seenServants = new Set<number>();
  const variants = [];
  const servantSummaries = [];
  for (const servant of servants) {
    const { id, collectionNo, name, className, type, rarity } = servant;
    if (!Number.isSafeInteger(collectionNo) || seenServants.has(collectionNo)) {
      throw new Error("Invalid or duplicate TW servant collection number " + collectionNo);
    }
    seenServants.add(collectionNo);
    const compact = compactServant(servant);
    servantSummaries.push({
      id, collectionNo, nameTW: name, className, type, rarity,
      noblePhantasms: compact.noblePhantasms, overWriteServantNames: variantAliases(servant),
    });
    const variant = buildServantVariants(servant);
    variants.push(variant);
    const dir = posix.join("assets", "servants", String(collectionNo));
    await writeDetail(posix.join(dir, "servant-tw.json"), compact);
    await writeDetail(posix.join(dir, "servant_variants_tw.json"), variant);
  }
  await writeJsonAtomic(join(stage, VARIANTS), variants.sort((a, b) => a.id - b.id), { arrayItemPerLine: true });

  const ceSummaries = [];
  const seenCes = new Set<number>();
  const seenCeIds = new Set<number>();
  if (!Array.isArray(rawCes) || rawCes.length === 0) throw new Error("Empty TW craft essence export");
  for (const raw of rawCes) {
    const collectionNo = Number((raw as { collectionNo?: number } | null)?.collectionNo);
    validateRawCraftEssence(raw, collectionNo);
    if (seenCes.has(collectionNo) || seenCeIds.has(raw.id)) {
      throw new Error("Duplicate TW craft essence " + collectionNo);
    }
    seenCes.add(collectionNo);
    seenCeIds.add(raw.id);
    const ce = compactCraftEssence(raw, events);
    ceSummaries.push({
      id: ce.id, collectionNo: ce.collectionNo, name: ce.name, rarity: ce.rarity,
      flag: ce.flag, flags: ce.flags, bonuses: craftEssenceSummary(ce),
    });
    await writeDetail(posix.join("assets", "ces", String(collectionNo), "craft-essence-tw.json"), ce);
  }
  for (const code of validateIds(mysticCodes, "mystic codes")) {
    await writeDetail(posix.join("assets", "mystic-codes", String(code.id), "mystic-code-tw.json"), code);
  }
  return { servants: servantSummaries, ces: ceSummaries, events: eventRows, items: itemRows, detailFiles };
}

function mergeRows(
  existing: Row[],
  taiwan: Row[],
  stripTaiwan: (row: Row) => Row | undefined,
  merge: (tw: Row, base: Row | undefined) => Row,
  regionalCollectionNumbers = false,
): Row[] {
  const merged = new Map<number, Row>();
  for (const row of existing) {
    const base = stripTaiwan(row);
    if (base) merged.set(base.id, base);
  }
  const numbers = new Map(existing.map(row => [row.collectionNo, row.id]));
  for (const row of taiwan) {
    const base = merged.get(row.id);
    // Images and client-facing IDs are keyed by collection number.
    if (row.collectionNo !== undefined && ((!regionalCollectionNumbers && base && base.collectionNo !== row.collectionNo)
      || (numbers.has(row.collectionNo) && numbers.get(row.collectionNo) !== row.id))) {
      throw new Error("TW collection number mismatch for Atlas ID " + row.id);
    }
    merged.set(row.id, merge(row, base));
  }
  return [...merged.values()];
}

const SUMMARY_PATHS = [
  "assets/catalogs/servants.json",
  "assets/catalogs/craft_essences.json",
  "assets/catalogs/events.json",
  "assets/catalogs/event_items.json",
] as const;

async function stageMergedCatalogs(root: string, stage: string, snapshot: TaiwanSnapshot): Promise<void> {
  const [servants, ces, events, items] = await Promise.all([
    readJson<Row[]>(join(root, SUMMARY_PATHS[0])),
    readJson<Row[]>(join(root, SUMMARY_PATHS[1])),
    readJson<{ schemaVersion: number; events: Row[] }>(join(root, SUMMARY_PATHS[2])),
    readJson<{ schemaVersion: number; items: Row[] }>(join(root, SUMMARY_PATHS[3])),
  ]);

  const mergedServants = mergeRows(servants, snapshot.servants, row => {
    const { nameTW, overWriteServantNames, ...base } = row;
    if (nameTW && !base.nameJP && !base.name_jp) return undefined;
    const aliases = Array.isArray(overWriteServantNames) ? overWriteServantNames.filter(alias => !alias.nameTW) : [];
    return aliases.length ? { ...base, overWriteServantNames: aliases } : base;
  }, (tw, base) => {
    if (!base) return tw;
    const { overWriteServantNames, ...fields } = base;
    const aliases = [...(Array.isArray(overWriteServantNames) ? overWriteServantNames : []),
      ...(Array.isArray(tw.overWriteServantNames) ? tw.overWriteServantNames : [])];
    return { ...fields, nameTW: tw.nameTW, ...(aliases.length ? { overWriteServantNames: aliases } : {}) };
  }).sort((a, b) => Number(a.collectionNo) - Number(b.collectionNo));

  const mergedCes = mergeRows(ces, snapshot.ces, row => {
    const { name_tw, collectionNoTW, regions, ...base } = row;
    const { TW, ...otherRegions } = (regions ?? {}) as Record<string, unknown>;
    if (TW && !otherRegions.JP && !otherRegions.CN) return undefined;
    return { ...base, ...(regions ? { regions: otherRegions } : {}) };
  }, (tw, base) => {
    const { name, bonuses, ...fields } = tw;
    return {
      ...(base ?? { ...fields, name, name_cn: null }),
      name_tw: name,
      ...(base && base.collectionNo !== fields.collectionNo ? { collectionNoTW: fields.collectionNo } : {}),
      regions: { JP: null, CN: null, ...(base?.regions as Record<string, unknown>), TW: bonuses },
    };
  }, true).sort((a, b) => Number(a.collectionNo) - Number(b.collectionNo));

  const mergedEvents = mergeRows(events.events, snapshot.events, row => {
    const { TW, nameTW, ...base } = row;
    return TW && !base.JP && !base.CN ? undefined : base;
  }, (tw, base) => {
    const { id, type, name, warIds, ...dates } = tw;
    return {
      ...(base ?? { id, type, name, nameCN: null, warIds, JP: null, CN: null }),
      nameTW: name,
      TW: { ...dates, ...(base && type !== base.type ? { type } : {}),
        ...(base && JSON.stringify(warIds) !== JSON.stringify(base.warIds) ? { warIds } : {}) },
    };
  }).sort((a, b) => a.id - b.id);

  const mergedItems = mergeRows(items.items, snapshot.items, row => {
    const { nameTW, iconTW, twOnly, ...base } = row;
    return twOnly ? undefined : base;
  }, (tw, base) => {
    const { id, name, type, background, iconTW } = tw;
    return {
      ...(base ?? { id, name, nameCN: null, type, background, icon: null, twOnly: true }),
      nameTW: name, iconTW,
    };
  }).sort((a, b) => a.id - b.id);

  await Promise.all([
    writeJsonAtomic(join(stage, SUMMARY_PATHS[0]), mergedServants, { format: formatResourceJson }),
    writeJsonAtomic(join(stage, SUMMARY_PATHS[1]), mergedCes, { arrayItemPerLine: true }),
    writeJsonAtomic(join(stage, SUMMARY_PATHS[2]), { ...events, events: mergedEvents }, { format: formatResourceJson }),
    writeJsonAtomic(join(stage, SUMMARY_PATHS[3]), { ...items, items: mergedItems }, { format: formatResourceJson }),
  ]);
}

async function download<T>(key: keyof typeof DEFAULT_FILES): Promise<T> {
  const url = new URL(DEFAULT_FILES[key], API);
  const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error("TW " + key + ": HTTP " + response.status);
  return await response.json() as T;
}

function isTaiwanDetailFile(path: string): boolean {
  return /^assets\/servants\/[1-9]\d*\/(?:servant-tw|servant_variants_tw)\.json$/.test(path)
    || /^assets\/ces\/[1-9]\d*\/craft-essence-tw\.json$/.test(path)
    || /^assets\/mystic-codes\/[1-9]\d*\/mystic-code-tw\.json$/.test(path);
}

async function publishCatalogs(root: string, lock: string, additions: readonly string[], deletions: string[]): Promise<void> {
  const applied: { file: string; hadPrevious: boolean; installed: boolean }[] = [];
  const obsolete = new Set(deletions);
  const backupRoot = join(lock, "previous");
  try {
    for (const file of [...additions, ...deletions]) {
      const dest = join(root, file);
      const backup = join(backupRoot, file);
      await mkdir(dirname(dest), { recursive: true });
      await mkdir(dirname(backup), { recursive: true });
      let hadPrevious = false;
      try {
        await copyFile(dest, backup);
        hadPrevious = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const state = { file, hadPrevious, installed: false };
      applied.push(state);
      if (!obsolete.has(file)) {
        await rename(join(lock, "staged", file), dest);
        state.installed = true;
      } else if (hadPrevious) {
        await rm(dest);
      }
    }
  } catch (installError) {
    const failures: unknown[] = [];
    for (const entry of applied.reverse()) {
      try {
        const path = join(root, entry.file);
        if (entry.hadPrevious) await rename(join(backupRoot, entry.file), path);
        else if (entry.installed) await rm(path);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) {
      throw new AggregateError([installError, ...failures], "Previous files for recovery are in " + backupRoot);
    }
    throw installError;
  }
}

async function installTaiwanData(root: string, input: string | undefined, mergeOnly: boolean): Promise<void> {
  const stateDir = join(root, "state");
  await mkdir(stateDir, { recursive: true });
  const lock = join(stateDir, ".update-tw-catalogs");
  await mkdir(lock);
  const stage = join(lock, "staged");
  let keepRecovery = false;
  try {
    const previous = await readOptional<TaiwanSnapshot>(join(root, SNAPSHOT));
    const snapshot = mergeOnly ? previous : await stageTaiwanData(stage, input
      ? <T>(key: keyof typeof DEFAULT_FILES) => readJson<T>(join(input, key + ".json"))
      : download,
    );
    if (!snapshot) return;

    await stageMergedCatalogs(root, stage, snapshot);
    if (!mergeOnly) await writeJsonAtomic(join(stage, SNAPSHOT), snapshot, { format: formatResourceJson });
    const detailFiles = new Set(snapshot.detailFiles);
    const obsolete = mergeOnly ? [] : (previous?.detailFiles ?? [])
      .filter(file => isTaiwanDetailFile(file) && !detailFiles.has(file));
    try {
      await publishCatalogs(root, lock, mergeOnly
        ? SUMMARY_PATHS
        : [...detailFiles, VARIANTS, ...SUMMARY_PATHS, SNAPSHOT], obsolete);
    } catch (error) {
      if (error instanceof AggregateError) keepRecovery = true;
      throw error;
    }
    console.log("TW catalogs: " + snapshot.servants.length + " servants, " + snapshot.ces.length + " craft essences");
  } finally {
    if (!keepRecovery) await rm(lock, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input] = process.argv.slice(2);
  const mergeOnly = input === "--merge-only";
  await installTaiwanData(requireDataRoot(), input && !mergeOnly ? resolve(input) : undefined, mergeOnly);
}
