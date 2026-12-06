import { REGIONS, regionSuffix } from "../../shared/regions.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const names = ["servants.json", ...REGIONS.map(region => `servants_variants${regionSuffix(region, "_")}.json`), "craft_essences.json", "events.json", "event_items.json"];

async function writeJson(file: string, data: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data));
}

test("catalogs:generate creates all regional catalogs from source data without existing summaries", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mash-catalog-command-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const region of REGIONS) {
    const servantStem = `servant${regionSuffix(region)}`;
    const servant = {
      id: 800100, collectionNo: 1, name: `${region} servant`, rarity: 4, skills: [],
      noblePhantasms: [{ id: 800101, name: region === "TW" ? "繁體寶具" : `${region} NP`, card: "arts" }],
      profile: { costume: {
        "800140": { id: 12 },
        "800190": { id: 17 },
        "800200": { id: 19 },
        ...(region === "JP" ? { "800210": { id: 20 } } : {}),
      } },
      extraAssets: { charaGraph: { ascension: { "1": "face" } } },
    };
    await writeJson(join(root, "assets/servants/1", `${servantStem}.json`), servant);
    await writeJson(join(root, "assets/servants/1", `${servantStem}-raw.json`), {
      ...servant,
      cost: 0,
      ascensionAdd: {
        overWriteServantName: { ascension: { "1": region === "TW" ? "繁體從者" : `${region} alias` } },
        overwriteCost: { ascension: {}, costume: {
          "17": 16, "19": 16, ...(region === "JP" ? { "20": 16 } : {}),
        } },
      },
    });
    const ceName = `craft-essence${regionSuffix(region)}-raw.json`;
    await writeJson(join(root, "assets/ces/1", ceName), {
      id: 200, collectionNo: 1, name: `${region} CE`, rarity: 5, cost: 12, skills: [], profile: {}, extraAssets: {},
    });
    await writeJson(join(root, `state/atlas-events-${region.toLowerCase()}.json`), [{
      id: 10, type: "eventQuest", name: `${region} event`, noticeAt: 0,
      startedAt: region === "JP" ? 1 : 10, endedAt: 20, finishedAt: 30, warIds: [],
    }]);
  }
  await mkdir(join(root, "assets/icons/items"), { recursive: true });
  await writeFile(join(root, "assets/icons/items/1.png"), "cached icon");
  const mock = join(root, "mock-atlas.mjs");
  // Every request in the existing update commands is served from fixtures.
  await writeFile(mock, `
    import { appendFileSync, readFileSync } from "node:fs";
    const regions = ${JSON.stringify(REGIONS)};
    const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
    globalThis.fetch = async (input) => {
      const url = String(input);
      const parsed = new URL(url);
      const region = parsed.pathname.split("/")[2];
      if (parsed.origin !== "https://api.atlasacademy.io") throw new Error("Unexpected fetch: " + url);
      if (parsed.pathname === "/info") {
        return Response.json(Object.fromEntries(regions.map(code => [code, { hash: "fixture", timestamp: 1 }])));
      }
      if (!regions.includes(region)) throw new Error("Unexpected fetch: " + url);
      const suffix = region === regions[0] ? "" : "-" + region.toLowerCase();
      const servantPath = "./assets/servants/1/servant" + suffix + "-raw.json";
      const equipPath = "./assets/ces/1/craft-essence" + suffix + "-raw.json";
      if (parsed.pathname.endsWith("/basic_servant.json")) return Response.json([read(servantPath)]);
      if (parsed.pathname.endsWith("/basic_equip.json")) return Response.json([read(equipPath)]);
      if (parsed.pathname.endsWith("/basic_event.json")) return Response.json(read("./state/atlas-events-" + region.toLowerCase() + ".json"));
      if (parsed.pathname.includes("/servant/")) return Response.json(read(servantPath));
      if (parsed.pathname.includes("/equip/")) return Response.json(read(equipPath));
      if (!parsed.pathname.endsWith("/nice_item.json")) throw new Error("Unexpected fetch: " + url);
      appendFileSync(new URL("./requests.txt", import.meta.url), region + "\\n");
      return new Response(JSON.stringify([{
        id: 1, type: "eventItem", name: region + " item", detail: "omit",
        background: "gold", icon: "https://static.atlasacademy.io/" + region + "/Items/1.png"
      }]));
    };
  `);
  await assert.rejects(access(join(root, "assets/catalogs")), { code: "ENOENT" });
  const npm = (script: string) => execFileAsync("npm", ["run", script], {
    cwd: repoRoot,
    env: { ...process.env, MASH_DATA_ROOT: root, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(mock).href}` },
  });
  await npm("atlas:start");
  for (const name of ["atlas-data-version.json", "atlas-ce-data-version.json"]) {
    const state = JSON.parse(await readFile(join(root, "state", name), "utf8"));
    assert.deepEqual(Object.keys(state).sort(), [...REGIONS].sort());
  }
  await npm("catalogs:generate");
  await npm("verify:variants");
  const outputs: Record<string, any> = {};
  for (const name of names) {
    const text = await readFile(join(root, "assets/catalogs", name), "utf8");
    const data = JSON.parse(text);
    outputs[name] = data;
    const records = Array.isArray(data) ? data : data.events ?? data.items;
    assert.equal(records.length, 1, name);
    assert.equal(text.split("\n").filter((line) => /^\s*\{"/.test(line)).length, 1, name);
  }
  assert.equal(outputs["servants.json"][0].nameCN, "CN servant");
  assert.equal(outputs["servants.json"][0].cost, 0);
  assert.deepEqual(outputs["servants.json"][0].costOverrides, {
    JP: { costume: { "800190": 16, "800200": 16, "800210": 16 } },
    CN: { costume: { "800190": 16, "800200": 16 } },
    TW: { costume: { "800190": 16, "800200": 16 } },
  });
  for (const name of REGIONS.map(region => `servants_variants${regionSuffix(region, "_")}.json`)) {
    assert.equal(outputs[name][0].id, 1);
    assert.deepEqual(outputs[name][0].variants[0].ids, [1]);
  }
  assert.equal(outputs["craft_essences.json"][0].name_cn, "CN CE");
  assert.equal(outputs["craft_essences.json"][0].cost, 12);
  const compactCe = JSON.parse(await readFile(join(root, "assets/ces/1/craft-essence-cn.json"), "utf8"));
  assert.equal(compactCe.cost, 12);
  assert.equal(outputs["events.json"].events[0].CN.startedAt, 10);
  assert.equal(outputs["events.json"].events[0].nameTW, "TW event");
  assert.equal(outputs["servants.json"][0].nameTW, "TW servant");
  assert.equal(outputs["servants.json"][0].noblePhantasms[0].nameTW, "繁體寶具");
  assert.equal(outputs["servants.json"][0].overWriteServantNames[0].nameTW, "繁體從者");
  assert.equal(outputs["craft_essences.json"][0].name_tw, "TW CE");
  assert.equal(outputs["event_items.json"].items[0].nameTW, "TW item");
  assert.equal(outputs["event_items.json"].items[0].nameCN, "CN item");
  assert.equal(outputs["event_items.json"].items[0].detail, undefined);
  assert.deepEqual((await readFile(join(root, "requests.txt"), "utf8")).trim().split("\n").sort(), [...REGIONS].sort());
  await assert.rejects(access(join(root, "resources")), { code: "ENOENT" });
});
