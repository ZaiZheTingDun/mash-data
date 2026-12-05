import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { requireDataRoot } from "../../shared/data-paths.ts";
import { formatResourceJson } from "../../shared/resource-json.ts";
import { fetchBasicCommandCodes } from "./api.js";
import { runWithConcurrency } from "./concurrency.js";
import { downloadFile, ensureDir, writeJsonAtomic } from "./fs-utils.js";
import { ASSETS_ROOT, CATALOGS_DIR, COMMAND_CODE_ICONS_DIR } from "./paths.js";
import type { Region } from "./types.js";

type CommandCodeRegion = Region | "TW";

type CommandCode = { id: number; collectionNo: number; name: string; face: string };
const run = promisify(execFile);

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseCommandCodes(index: unknown, region: CommandCodeRegion): CommandCode[] {
  if (!Array.isArray(index) || !index.length) {
    throw new Error(`${region} command code list is missing or empty`);
  }
  const seen = new Set<number>();
  const records = index.map((value: unknown) => {
    if (!value || typeof value !== "object") throw new Error(`${region} invalid command code entry`);
    const { id, collectionNo, name, face } = value as Record<string, unknown>;
    if (!isPositiveInteger(id) || seen.has(id) || !isPositiveInteger(collectionNo)
      || typeof name !== "string" || !name.trim()
      || typeof face !== "string" || !face.startsWith("https://")) {
      throw new Error(`${region} invalid or duplicate command code: ${String(id)}`);
    }
    seen.add(id);
    return { id, collectionNo, name, face };
  });
  return records.sort((a, b) => a.id - b.id);
}

async function validateSnapshot(assets: string, region: string): Promise<void> {
  const source = fileURLToPath(new URL("../../scripts/validate_command_codes.py", import.meta.url));
  const built = fileURLToPath(new URL("../../../../scripts/validate_command_codes.py", import.meta.url));
  await run("python3", [existsSync(source) ? source : built, assets, region]);
}

async function installSnapshot(stage: string, catalog: string, icons: string): Promise<void> {
  await ensureDir(dirname(catalog));
  await ensureDir(dirname(icons));
  const lock = join(dirname(ASSETS_ROOT), `.${basename(catalog)}.update`);
  await mkdir(lock);
  const backup = join(lock, "icons");
  let backedUp = false;
  let installed = false;
  let keepBackup = false;
  try {
    try {
      await rename(icons, backup);
      backedUp = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await rename(join(stage, relative(ASSETS_ROOT, icons)), icons);
    installed = true;
    // The catalog is replaced last, after the complete icon directory is in place.
    await rename(join(stage, relative(ASSETS_ROOT, catalog)), catalog);
  } catch (error) {
    try {
      if (installed) await rm(icons, { recursive: true });
      if (backedUp) await rename(backup, icons);
    } catch (rollbackError) {
      keepBackup = true;
      throw new AggregateError([error, rollbackError], `Command code rollback failed. Recovery directory: ${lock}`);
    }
    throw error;
  } finally {
    if (!keepBackup) await rm(lock, { recursive: true, force: true });
  }
}

export async function downloadCommandCodes(options: {
  regions?: readonly CommandCodeRegion[];
  fetcher?: (region: CommandCodeRegion) => Promise<unknown>;
  downloader?: (url: string, path: string) => Promise<void>;
} = {}): Promise<void> {
  const root = requireDataRoot();
  const failures: Error[] = [];
  for (const region of options.regions ?? ["CN", "JP"] as const) {
    const server = region.toLowerCase();
    const icons = join(COMMAND_CODE_ICONS_DIR, server);
    const catalog = join(CATALOGS_DIR, `command-codes-${server}.json`);
    const stage = await mkdtemp(join(root, `.command-codes-${server}-`));
    try {
      const records = parseCommandCodes(await (options.fetcher ?? fetchBasicCommandCodes)(region), region);
      const stagedIcons = join(stage, relative(ASSETS_ROOT, icons));
      await ensureDir(stagedIcons);
      const downloadErrors: Error[] = [];
      await runWithConcurrency(records, 6, 100, async ({ id, face }) => {
        try {
          await (options.downloader ?? downloadFile)(face, join(stagedIcons, `${id}.png`));
        } catch (cause) {
          // Let all workers finish before removing the staging directory.
          downloadErrors.push(new Error(`${region} command code ${id} download failed`, { cause }));
        }
      });
      if (downloadErrors.length) throw new AggregateError(downloadErrors, `${downloadErrors.length} icon downloads failed`);
      await writeJsonAtomic(join(stage, relative(ASSETS_ROOT, catalog)),
        records.map(({ id, collectionNo, name }) => ({ id, collectionNo, name })),
        { format: formatResourceJson });
      await validateSnapshot(stage, server);
      await installSnapshot(stage, catalog, icons);
      console.log(`[${region}] Command codes: ${records.length} icons`);
    } catch (cause) {
      failures.push(new Error(`${region} command code update failed`, { cause }));
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  if (failures.length) throw new AggregateError(failures, "Command code update failed");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const regions = process.argv.includes("--tw") ? ["TW"] as const : undefined;
  downloadCommandCodes({ regions }).catch(error => { console.error(error); process.exitCode = 1; });
}
