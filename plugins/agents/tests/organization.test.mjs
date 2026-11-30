import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv from "ajv";
import { availableManagers, pruneReportsTo } from "../shared/organization.ts";

test("manager choices exclude the member and its descendants", () => {
  const members = ["lead", "planner", "builder", "reviewer", "constructor"];
  const reportsTo = [
    { memberId: "planner", managerId: "lead" },
    { memberId: "builder", managerId: "planner" },
    { memberId: "reviewer", managerId: "builder" },
  ];
  assert.deepEqual(availableManagers(members, reportsTo, "lead"), [
    "constructor",
  ]);
  assert.deepEqual(availableManagers(members, reportsTo, "planner"), [
    "lead",
    "constructor",
  ]);
  assert.deepEqual(
    availableManagers(members, undefined, "constructor"),
    members.slice(0, -1),
  );
});

test("removing a member returns its direct reports to the team root", () => {
  const reportsTo = [
    { memberId: "planner", managerId: "lead" },
    { memberId: "builder", managerId: "planner" },
    { memberId: "reviewer", managerId: "builder" },
  ];
  assert.deepEqual(pruneReportsTo(["lead", "builder", "reviewer"], reportsTo), [
    { memberId: "reviewer", managerId: "builder" },
  ]);
  assert.equal(reportsTo.length, 3);
});

test("agent settings command schema allows optional well-formed reporting edges", async () => {
  const manifest = JSON.parse(
    await readFile(new URL("../yomni-manifest.json", import.meta.url), "utf8"),
  );
  const command = manifest.declarations.provides.commands.find(
    (entry) => entry.id === "yomni.agents.settings.save",
  );
  const validate = new Ajv().compile(command.inputSchema);
  const profile = {
    id: "team",
    name: "Team",
    description: "",
    prompt: "Coordinate the team",
    kind: "team",
    members: ["planner", "builder"],
    archived: false,
  };
  const request = { revision: 0, scope: "personal", profile };
  assert.equal(validate(request), true);
  const reportsTo = [{ memberId: "builder", managerId: "planner" }];
  assert.equal(
    validate({ ...request, profile: { ...profile, reportsTo } }),
    true,
  );
  for (const invalid of [
    [{ memberId: "builder" }],
    [{ memberId: "builder", managerId: "" }],
    [{ ...reportsTo[0], arbitrary: "value" }],
  ]) {
    assert.equal(
      validate({ ...request, profile: { ...profile, reportsTo: invalid } }),
      false,
    );
  }
});
