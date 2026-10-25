import { test } from "node:test";
import assert from "node:assert/strict";
import { describeRoles } from "../src/role-catalog.ts";

test("role discovery exposes frozen responsibilities and tool policy without granting capabilities", () => {
  const roles = [
    { id: "reader", name: "Reader", prompt: "Review existing files", tools: ["filesystem_read"] },
    { id: "writer", name: "Writer", prompt: "Implement assigned files", tools: ["filesystem_read", "filesystem_create"] },
    { id: "default", name: "Default", prompt: "Investigate" },
  ];
  const catalog = describeRoles(roles);
  assert.equal(catalog[0].instructions, roles[0].prompt);
  assert.deepEqual(catalog[0].tools, ["filesystem_read"]);
  assert.deepEqual(catalog[1].tools, roles[1].tools);
  assert.equal(catalog[2].tools, "read-only");
  assert.equal(roles[2].tools, undefined);
});
