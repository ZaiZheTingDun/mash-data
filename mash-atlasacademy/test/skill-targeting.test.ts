import "./setup-data-root.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { compactServant, hasCurrentServantCatalogFields } from "../src/compact-servant.js";
import { classifySkillTargeting } from "../src/skill-targeting.js";

const selfTargetBranches = {
  condBranchSkillInfo: [
    { condType: "isSelfTarget", condValue: [0], skillId: 970731 },
    { condType: "isSelfTarget", condValue: [1], skillId: 970732 },
  ],
};

test("classifies the four selectable target modes and Other", () => {
  assert.equal(classifySkillTargeting({ functions: [{ funcTargetType: "ptOne" }] }), "singleAlly");
  assert.equal(
    classifySkillTargeting({ functions: [{ funcTargetType: "ptOneOther" }] }),
    "singleAllyExceptSelf",
  );
  assert.equal(
    classifySkillTargeting({
      functions: [{ funcTargetType: "ptOne" }, { funcTargetType: "ptOneOther" }],
    }),
    "mixed",
  );
  assert.equal(
    classifySkillTargeting({ functions: [], script: selfTargetBranches }),
    "singleAllyIncludingSelf",
  );
  assert.equal(classifySkillTargeting({ functions: [{ funcTargetType: "self" }] }), "Other");
  assert.equal(classifySkillTargeting({ functions: [] }), "Other");
  assert.equal(
    classifySkillTargeting({
      functions: [],
      script: { condBranchSkillInfo: [{ condType: "isSelfTarget", condValue: [1] }] },
    }),
    "Other",
  );
});

test("Touko's first skill selects an ally even with only self effects and a stale cache", () => {
  const skill = {
    id: 2746650, num: 1, name: "人形師 EX",
    functions: [{ funcTargetType: "self" }, { funcTargetType: "self" }],
    script: {
      skillScript_2: 1,
      condBranchSkillInfo: [
        { condType: "condType3", condValue: [1], skillId: 2746675 },
        { condType: "condType3", condValue: [0], skillId: 2746700 },
        { condType: "none", skillId: 2746725 },
      ],
    },
  };
  const raw = { id: 506200, collectionNo: 490, skills: [skill] };
  const compact = compactServant(raw);
  const [first] = compact.skills as Array<Record<string, unknown>>;
  assert.equal(first?.targetingMode, "singleAlly");
  assert.equal(classifySkillTargeting({ ...skill, id: 999 }), "Other");
  assert.equal(hasCurrentServantCatalogFields(compact, raw), true);
  const stale = { ...compact, skills: [{ ...first, targetingMode: "Other" }] };
  assert.equal(hasCurrentServantCatalogFields(stale, raw), false);
});

test("compact servant keeps the target mode and branch evidence", () => {
  const compact = compactServant({
    id: 445,
    skills: [
      { id: 2511650, num: 3, name: "公主的指令 EX", functions: [], script: selfTargetBranches },
      { id: 2510550, num: 1, name: "胸部之袋 A", functions: [] },
    ],
  });
  const skills = compact.skills as Array<Record<string, unknown>>;
  assert.equal(skills[0]?.targetingMode, "singleAllyIncludingSelf");
  assert.deepEqual((skills[0]?.script as Record<string, unknown>).condBranchSkillInfo, [
    { condType: "isSelfTarget", condValue: [0], skillId: 970731 },
    { condType: "isSelfTarget", condValue: [1], skillId: 970732 },
  ]);
  assert.equal(skills[1]?.targetingMode, "Other");
});
