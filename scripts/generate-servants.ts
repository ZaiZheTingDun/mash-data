#!/usr/bin/env node
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { requireDataRoot } from "../shared/data-paths.ts";
import { PRIMARY_REGION, REGIONS, readRegions, regionRecord, regionSuffix } from "../shared/regions.ts";
import { formatResourceJson } from "../shared/resource-json.ts";
import type { Region, ServantCostOverrides, ServantTrait, ServantTraitAddition, ServantTraitOverrides } from "../mash-atlasacademy/src/types.ts";

interface NameOverrides {
  ascension?: Record<string, unknown>;
  costume?: Record<string, unknown>;
}

interface NoblePhantasmInput {
  id: number;
  name?: unknown;
  ruby?: unknown;
  card?: unknown;
}

interface ServantInput {
  id: number;
  collectionNo: number;
  name?: unknown;
  classId?: number;
  className?: unknown;
  type?: string;
  rarity: number;
  cost?: number;
  traits?: ServantTrait[];
  traitAdd?: ServantTraitAddition[];
  noblePhantasms?: NoblePhantasmInput[];
  profile?: { costume?: Record<string, { id: number }> };
  ascensionAdd?: {
    individuality?: ServantTraitOverrides;
    overwriteCost?: ServantCostOverrides;
    overWriteTDName?: NameOverrides;
    overWriteTDRuby?: NameOverrides;
    overWriteServantName?: NameOverrides;
  };
}

type RegionalNames = Partial<Record<`name${Region}`, string>>;
type ServantSources = Record<Region, ServantInput | undefined>;

interface ResourceNoblePhantasm extends RegionalNames {
  id: number;
  name: string;
  nameJP: string;
  nameCN: string;
  card: string;
  cardName: string;
}

interface ServantNameOverride extends RegionalNames {
  ids: number[];
  nameJP: string;
  nameCN: string;
}

interface ResourceTraitOverrides {
  ascension?: Record<string, number[]>;
  costume?: Record<string, number[]>;
}

type ResourceTraitAddition = Omit<ServantTraitAddition, "trait"> & { trait: number[] };

interface ResourceServant {
  id: number;
  collectionNo: number;
  nameCN: string;
  nameJP: string;
  classId?: number;
  className: string;
  type?: string;
  rarity: number;
  cost?: number;
  costOverrides?: Partial<Record<Region, ServantCostOverrides>>;
  traits: Record<Region, number[] | null>;
  traitOverrides: Record<Region, ResourceTraitOverrides | null>;
  traitAdd: Record<Region, ResourceTraitAddition[] | null>;
  noblePhantasms: ResourceNoblePhantasm[];
  overWriteServantNames?: ServantNameOverride[];
}

// Explicit input/output arguments are resolved from the caller for fixture use.
const explicitPaths = process.argv[2] !== undefined && process.argv[3] !== undefined;
const rootDir = explicitPaths ? process.cwd() : requireDataRoot();

const outputPath = resolve(rootDir, process.argv[2] ?? "assets/catalogs/servants.json");
const servantsDir = resolve(rootDir, process.argv[3] ?? "assets/servants");

const CARD_BY_ID: Record<string, string> = {
  1: "arts",
  2: "buster",
  3: "quick",
};

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

async function readJsonIfExists<T>(path: string): Promise<T | undefined> {
  try {
    return await readJson<T>(path);
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") return undefined;
    throw err;
  }
}

function displayNpName(np: NoblePhantasmInput | undefined): string | undefined {
  return asNonEmptyString(np?.ruby) || asNonEmptyString(np?.name);
}

function isUsableNpName(name: string | undefined): name is string {
  return Boolean(name && name !== "？？？" && name !== "???");
}

function cardName(card: unknown): string | undefined {
  return CARD_BY_ID[String(card)] ?? asNonEmptyString(card)?.toLowerCase();
}

function normalizeKey(value: unknown): string {
  return String(value ?? "")
    .trim()
    .normalize("NFKC")
    .replace(/[·・･‧\s/／]+/g, "");
}

function buildNpById(servant: ServantInput | undefined): Map<number, NoblePhantasmInput> {
  const map = new Map<number, NoblePhantasmInput>();
  for (const np of servant?.noblePhantasms ?? []) {
    if (Number.isInteger(np?.id)) map.set(np.id, np);
  }
  return map;
}

function tdNameOverrides(servant: ServantInput | undefined): NameOverrides {
  return servant?.ascensionAdd?.overWriteTDName ?? {};
}

function tdRubyOverrides(servant: ServantInput | undefined): NameOverrides {
  return servant?.ascensionAdd?.overWriteTDRuby ?? {};
}

function localizedNames(read: (region: Region) => unknown): RegionalNames {
  const entries = REGIONS.flatMap(region => {
    const name = read(region);
    return typeof name === "string" && name.trim() ? [[`name${region}`, name]] : [];
  });
  return Object.fromEntries(entries);
}

function buildNoblePhantasmNameOverrides(
  servants: ServantSources,
  baseNp: ResourceNoblePhantasm | undefined,
): ResourceNoblePhantasm[] {
  if (!baseNp) return [];
  const names = regionRecord(region => tdNameOverrides(servants[region]));
  const rubies = regionRecord(region => tdRubyOverrides(servants[region]));
  const result: ResourceNoblePhantasm[] = [];

  for (const scope of ["ascension", "costume"] as const) {
    const keys = new Set(REGIONS.flatMap(region => Object.keys(names[region][scope] ?? {})));
    for (const key of keys) {
      const firstName = REGIONS.map(region => asNonEmptyString(names[region][scope]?.[key])).find(isUsableNpName);
      if (!firstName) continue;

      const nameCn = asNonEmptyString(names.CN[scope]?.[key]) ?? firstName;
      const name = asNonEmptyString(rubies.CN[scope]?.[key])
        ?? asNonEmptyString(rubies[PRIMARY_REGION][scope]?.[key]) ?? nameCn;
      result.push({
        id: baseNp.id, card: baseNp.card, cardName: baseNp.cardName,
        ...localizedNames(region => names[region][scope]?.[key]),
        name, nameJP: firstName, nameCN: nameCn,
      });
    }
  }

  return result;
}

function noblePhantasmKey(np: ResourceNoblePhantasm): string {
  return [...REGIONS.map(region => normalizeKey(np[`name${region}`])), np.cardName].join("|");
}

function buildNoblePhantasms(primary: ServantInput, servants: ServantSources): ResourceNoblePhantasm[] {
  const sources = regionRecord(region => buildNpById(servants[region]));
  const resultIndexByKey = new Map<string, number>();
  const camelResult: ResourceNoblePhantasm[] = [];

  for (const jpNp of primary.noblePhantasms ?? []) {
    const nameJp = asNonEmptyString(jpNp.name);
    if (!isUsableNpName(nameJp)) continue;

    const cnNp = sources.CN.get(jpNp.id);
    const nameCn = asNonEmptyString(cnNp?.name) ?? nameJp;
    const name = displayNpName(cnNp) ?? displayNpName(jpNp) ?? nameJp;
    const rawCard = asNonEmptyString(jpNp.card) ?? "";
    const compatibleCard = cardName(rawCard) ?? rawCard;
    const camelNp = {
      id: jpNp.id,
      ...localizedNames(region => sources[region].get(jpNp.id)?.name),
      name,
      nameJP: nameJp,
      nameCN: nameCn,
      card: rawCard,
      cardName: compatibleCard,
    };
    const dedupeKey = noblePhantasmKey(camelNp);
    const existingIndex = resultIndexByKey.get(dedupeKey);
    if (existingIndex === undefined) {
      resultIndexByKey.set(dedupeKey, camelResult.length);
      camelResult.push(camelNp);
      continue;
    }

    if (camelNp.id > camelResult[existingIndex].id) {
      camelResult[existingIndex] = camelNp;
    }
  }

  const baseNp = camelResult.reduce<ResourceNoblePhantasm | undefined>(
    (greatest, np) => (!greatest || np.id > greatest.id ? np : greatest),
    undefined,
  );
  for (const overrideNp of buildNoblePhantasmNameOverrides(servants, baseNp)) {
    const dedupeKey = noblePhantasmKey(overrideNp);
    if (resultIndexByKey.has(dedupeKey)) continue;
    resultIndexByKey.set(dedupeKey, camelResult.length);
    camelResult.push(overrideNp);
  }

  return camelResult;
}

function ascensionVariantId(limitCount: number): number | undefined {
  if (limitCount === 0) return 1;
  if (limitCount === 1 || limitCount === 2) return 2;
  if (limitCount === 3 || limitCount === 4) return limitCount;
  return undefined;
}

function buildCostumeVariantIdByLimitCount(servants: ServantSources): Map<number, number> {
  const result = new Map<number, number>();

  for (const region of REGIONS) {
    const servant = servants[region];
    for (const [battleCharaIdValue, costume] of Object.entries(
      servant?.profile?.costume ?? {},
    )) {
      const battleCharaId = Number(battleCharaIdValue);
      const limitCount = costume?.id;
      if (!Number.isInteger(battleCharaId) || !Number.isInteger(limitCount)) {
        continue;
      }
      if (!result.has(limitCount)) result.set(limitCount, battleCharaId);
    }
  }

  return result;
}

function buildOverWriteServantNames(servants: ServantSources): ServantNameOverride[] {
  const overwrites = regionRecord(region => servants[region]?.ascensionAdd?.overWriteServantName ?? {});
  const costumes = buildCostumeVariantIdByLimitCount(servants);
  const byName = new Map<string, ServantNameOverride>();
  const result: ServantNameOverride[] = [];

  for (const scope of ["ascension", "costume"] as const) {
    const keys = new Set(REGIONS.flatMap(region => Object.keys(overwrites[region][scope] ?? {})));
    for (const key of keys) {
      const variantId = scope === "ascension" ? ascensionVariantId(Number(key)) : costumes.get(Number(key));
      const names = localizedNames(region => overwrites[region][scope]?.[key]);
      const nameJP = REGIONS.map(region => names[`name${region}`]).find(name => name !== undefined);
      if (variantId === undefined || !nameJP) continue;
      const entry = { ...names, ids: [variantId], nameJP, nameCN: names.nameCN ?? nameJP };
      const dedupeKey = JSON.stringify(REGIONS.map(region => entry[`name${region}`]));
      const existing = byName.get(dedupeKey);
      if (existing) {
        if (!existing.ids.includes(variantId)) existing.ids.push(variantId);
      } else {
        byName.set(dedupeKey, entry);
        result.push(entry);
      }
    }
  }

  for (const entry of result) entry.ids.sort((a, b) => a - b);
  return result;
}

function resourceTraits(traits: ServantTrait[] | undefined): number[] | null {
  if (!Array.isArray(traits)) return null;
  return [...new Set(traits.map((trait) => trait.id))].sort((a, b) => a - b);
}

function resourceTraitOverrides(overrides: ServantTraitOverrides | undefined): ResourceTraitOverrides | null {
  if (!overrides) return null;
  const result: ResourceTraitOverrides = {};
  for (const scope of ["ascension", "costume"] as const) {
    if (overrides[scope]) result[scope] = Object.fromEntries(
      Object.entries(overrides[scope]).map(([id, traits]) => [id, resourceTraits(traits) ?? []]),
    );
  }
  return result;
}

function resourceTraitAdditions(additions: ServantTraitAddition[] | undefined): ResourceTraitAddition[] | null {
  return additions?.map((addition) => ({ ...addition, trait: resourceTraits(addition.trait) ?? [] })) ?? null;
}

function resourceCostOverrides(servant: ServantInput | undefined): ServantCostOverrides | undefined {
  const overrides = servant?.ascensionAdd?.overwriteCost;
  if (!overrides) return undefined;

  const result: ServantCostOverrides = {};
  if (overrides.ascension && Object.keys(overrides.ascension).length) {
    result.ascension = overrides.ascension;
  }
  // Atlas keys costume overrides by limit count. Catalog variants use battleCharaId.
  const costume: Record<string, number> = {};
  for (const [battleCharaId, form] of Object.entries(servant?.profile?.costume ?? {})) {
    const cost = overrides.costume?.[form.id];
    if (cost !== undefined) costume[battleCharaId] = cost;
  }
  if (Object.keys(costume).length) result.costume = costume;
  return Object.keys(result).length ? result : undefined;
}

async function withCostFromRaw(servant: ServantInput, rawPath: string): Promise<ServantInput> {
  // Catalog generation can run before the download step upgrades old compact files.
  if (servant.cost !== undefined) return servant;
  const raw = await readJsonIfExists<ServantInput>(rawPath);
  if (!raw) return servant;
  return {
    ...servant,
    cost: raw.cost,
    ascensionAdd: { ...servant.ascensionAdd, overwriteCost: raw.ascensionAdd?.overwriteCost },
  };
}

function buildEntry(jpServant: ServantInput, sources: ServantSources): ResourceServant {
  const cnServant = sources.CN;
  const collectionNo = jpServant.collectionNo;
  const id = jpServant.id;
  const nameJp = asNonEmptyString(jpServant.name) ?? "";
  const nameCn = asNonEmptyString(cnServant?.name) ?? nameJp;
  const className = asNonEmptyString(jpServant.className) ?? "";
  const rarity = Number.isInteger(jpServant.rarity) ? jpServant.rarity : 0;
  const costs = regionRecord(region => resourceCostOverrides(sources[region]));
  const names = localizedNames(region => sources[region]?.name);
  const nps = buildNoblePhantasms(jpServant, sources);
  const overWriteServantNames = buildOverWriteServantNames(sources);

  const entry: ResourceServant = {
    id,
    collectionNo,
    ...names,
    nameCN: nameCn,
    nameJP: nameJp,
    classId: jpServant.classId,
    className,
    type: jpServant.type,
    rarity,
    cost: jpServant.cost,
    ...(Object.values(costs).some(Boolean) ? { costOverrides: costs } : {}),
    traits: regionRecord(region => resourceTraits(sources[region]?.traits)),
    traitOverrides: regionRecord(region => resourceTraitOverrides(sources[region]?.ascensionAdd?.individuality)),
    traitAdd: regionRecord(region => resourceTraitAdditions(sources[region]?.traitAdd)),
    noblePhantasms: nps,
  };
  if (overWriteServantNames.length > 0) {
    entry.overWriteServantNames = overWriteServantNames;
  }

  return entry;
}

const names = await readdir(servantsDir);
const collectionNos = names
  .map((name) => Number(name))
  .filter((value) => Number.isInteger(value) && value > 0)
  .sort((a, b) => a - b);

const servants: ResourceServant[] = [];
const missingCn: number[] = [];
for (const collectionNo of collectionNos) {
  const servantDir = resolve(servantsDir, String(collectionNo));
  const sources = await readRegions(async region => {
    const stem = `servant${regionSuffix(region)}`;
    const servant = await readJsonIfExists<ServantInput>(resolve(servantDir, `${stem}.json`));
    return servant && withCostFromRaw(servant, resolve(servantDir, `${stem}-raw.json`));
  });
  const primary = REGIONS.map(region => sources[region]).find(source => source !== undefined);
  if (!primary) throw new Error(`Missing servant JSON in ${servantDir}`);
  if (!sources.CN) missingCn.push(collectionNo);
  servants.push(buildEntry(primary, sources));
}

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, formatResourceJson(servants), "utf8");

console.log(`Generated ${servants.length} servants -> ${outputPath}`);
if (missingCn.length > 0) {
  console.log(
    `CN servant JSON missing for ${missingCn.length} servant(s); used JP fallback names.`,
  );
}
