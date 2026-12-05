import "./setup-data-root.js";
import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { downloadCommandCodes } from "../src/download-command-codes.js";
import { CATALOGS_DIR, COMMAND_CODE_ICONS_DIR } from "../src/paths.js";
import type { Region } from "../src/types.js";

type CommandCodeRegion = Region | "TW";

const cnPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAFklEQVR4nGOcxsCYwsDAwMDEAAVwBgAYvAEBzbJz9wAAAABJRU5ErkJggg==", "base64");
const jpPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAFklEQVR4nGNkmMbIwMDAwMDEAAVwBgAPKgCduNaiUgAAAABJRU5ErkJggg==", "base64");
const opaquePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFElEQVR4nGOUZGBlYGBgYmBgQFAAAqIAJMeOu5AAAAAASUVORK5CYII=", "base64");
const sharedId = 8400010;
const staleId = 8400020;

function atlasRecord(region: CommandCodeRegion, id: number, name: string) {
  return { id, collectionNo: (id - sharedId) / 10 + 1, name, rarity: 1,
    face: `https://static.atlasacademy.io/${region}/CommandCodes/c_${id}.png` };
}

const lists = {
  CN: [atlasRecord("CN", staleId, "将移除"), atlasRecord("CN", sharedId, "纹章：人类")],
  JP: [atlasRecord("JP", sharedId, "人間の紋章")],
  TW: [atlasRecord("TW", sharedId, "紋章：人類")],
};
const fixture = {
  fetcher: async (region: CommandCodeRegion) => lists[region],
  downloader: async (url: string, dest: string) => writeFile(dest, url.includes("/CN/") ? cnPng : jpPng),
};

async function snapshot(region: string) {
  const dir = join(COMMAND_CODE_ICONS_DIR, region);
  const names = (await readdir(dir)).sort();
  return {
    catalog: await readFile(join(CATALOGS_DIR, `command-codes-${region}.json`), "utf8"),
    icons: Object.fromEntries(await Promise.all(names.map(async name => [name, await readFile(join(dir, name))]))),
  };
}

test("keeps regional source bytes, sorts by internal ID, and replaces only complete regional snapshots", async () => {
  await downloadCommandCodes(fixture);
  const cn = await snapshot("cn");
  const jp = await snapshot("jp");
  await downloadCommandCodes({ ...fixture, regions: ["TW"] });
  const tw = await snapshot("tw");
  assert.deepEqual(JSON.parse(tw.catalog), [{ id: sharedId, collectionNo: 1, name: "紋章：人類" }]);
  assert.deepEqual(tw.icons[`${sharedId}.png`], jpPng);
  assert.deepEqual(await snapshot("cn"), cn);
  assert.deepEqual(await snapshot("jp"), jp);
  assert.deepEqual(JSON.parse(cn.catalog), [
    { id: sharedId, collectionNo: 1, name: "纹章：人类" },
    { id: staleId, collectionNo: 2, name: "将移除" },
  ]);
  assert.deepEqual(JSON.parse(jp.catalog), [{ id: sharedId, collectionNo: 1, name: "人間の紋章" }]);
  assert.deepEqual(cn.icons[`${sharedId}.png`], cnPng);
  assert.deepEqual(jp.icons[`${sharedId}.png`], jpPng);

  await downloadCommandCodes(fixture);
  assert.deepEqual(await snapshot("cn"), cn);
  assert.deepEqual(await snapshot("jp"), jp);

  const failedDownload = async (url: string, dest: string) => {
    if (url.includes(`/CN/CommandCodes/c_${sharedId}.png`)) {
      await writeFile(dest, "partial download");
      throw new Error("fixture download failed");
    }
    await fixture.downloader(url, dest);
  };
  await assert.rejects(downloadCommandCodes({ ...fixture, downloader: failedDownload }), /Command code update failed/);
  assert.deepEqual(await snapshot("cn"), cn);
  assert.deepEqual(await snapshot("jp"), jp);

  const update = {
    ...fixture,
    fetcher: async (region: CommandCodeRegion) => region === "CN"
      ? [atlasRecord("CN", sharedId, "更新名称")] : lists.JP,
  };
  await assert.rejects(downloadCommandCodes({
    ...update,
    downloader: async (url, dest) => url.includes("/CN/") ? writeFile(dest, opaquePng) : fixture.downloader(url, dest),
  }), /Command code update failed/);
  assert.deepEqual(await snapshot("cn"), cn);
  assert.deepEqual(await snapshot("jp"), jp);

  await downloadCommandCodes(update);
  const updated = await snapshot("cn");
  assert.deepEqual(JSON.parse(updated.catalog), [{ id: sharedId, collectionNo: 1, name: "更新名称" }]);
  assert.deepEqual(updated.icons, { [`${sharedId}.png`]: cnPng });
  assert.deepEqual(await snapshot("jp"), jp);
});
