import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

test("rebuild merges Taiwan into the shared catalogs without replacing other regions", async t => {
  const root = await mkdtemp(join(tmpdir(), "mash-taiwan-catalogs-"));
  t.after(() => rm(root, { force: true, recursive: true }));

  const files = {
    servants: "assets/catalogs/servants.json",
    ces: "assets/catalogs/craft_essences.json",
    events: "assets/catalogs/events.json",
    items: "assets/catalogs/event_items.json",
    snapshot: "state/atlas-catalogs-tw.json",
  };
  async function write(relative: string, value: unknown) {
    const path = join(root, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(value));
  }
  const read = async (relative: string) => JSON.parse(await readFile(join(root, relative), "utf8"));
  const merge = () => run(process.execPath, [
    "--import", "tsx",
    fileURLToPath(new URL("../src/download-taiwan.ts", import.meta.url)),
    "--merge-only",
  ], { env: { ...process.env, MASH_DATA_ROOT: root } });

  const baseCe = { id: 90086001, collectionNo: 102022, name: "简中版6周年纪念", regions: { JP: null, CN: {} } };
  const baseServant = { id: 12, collectionNo: 1, nameJP: "マシュ", nameCN: "玛修" };
  const dates = { noticeAt: 0, startedAt: 1, endedAt: 5, finishedAt: 6 };
  const baseEvent = { id: 1, name: "JP event", nameCN: null, type: "eventQuest", warIds: [], JP: dates, CN: null };
  const baseItem = { id: 1, name: "JP item", nameCN: "道具", type: "eventItem", background: "gold", icon: "icons/items/1.png" };
  await write(files.servants, [baseServant]);
  await write(files.ces, [baseCe]);
  await write(files.events, { schemaVersion: 2, events: [baseEvent] });
  await write(files.items, { schemaVersion: 2, items: [baseItem] });
  await write(files.snapshot, {
    servants: [{ id: 12, collectionNo: 1, nameTW: "瑪修" }],
    ces: [{ id: 90086001, collectionNo: 302023, name: "繁中版6週年紀念", bonuses: {} }],
    events: [{ id: 1, name: "活動", type: "eventQuest", warIds: [], ...dates, endedAt: 4 }],
    items: [{ id: 1, name: "兌換道具", type: "eventItem", background: "gold", iconTW: "icons/items/2.png" }],
    detailFiles: [],
  });

  await merge();
  assert.deepEqual(await read(files.servants), [{ ...baseServant, nameTW: "瑪修" }]);
  assert.deepEqual(await read(files.ces), [{
    ...baseCe, collectionNoTW: 302023, name_tw: "繁中版6週年紀念", regions: { JP: null, CN: {}, TW: {} },
  }]);
  assert.deepEqual((await read(files.events)).events, [{ ...baseEvent, nameTW: "活動", TW: { ...dates, endedAt: 4 } }]);
  assert.deepEqual((await read(files.items)).items, [{ ...baseItem, nameTW: "兌換道具", iconTW: "icons/items/2.png" }]);

  const catalogs = [files.servants, files.ces, files.events, files.items];
  const before = await Promise.all(catalogs.map(relative => readFile(join(root, relative), "utf8")));
  await merge();
  assert.deepEqual(await Promise.all(catalogs.map(relative => readFile(join(root, relative), "utf8"))), before);
});
