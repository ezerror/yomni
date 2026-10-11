import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { developmentPluginDirectories } from "./development-plugin-selection.mjs";

test("development selection preserves required plugins when examples are absent", (t) => {
  const root = mkdtempSync(join(tmpdir(), "modera-dev-selection-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(developmentPluginDirectories(["filesystem"], root), [
    "filesystem",
  ]);
});

test("development selection includes available examples once", (t) => {
  const root = mkdtempSync(join(tmpdir(), "modera-dev-selection-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "starlight-theme"));
  mkdirSync(join(root, "glass-theme"));
  assert.deepEqual(
    developmentPluginDirectories(["filesystem", "starlight-theme"], root),
    ["filesystem", "starlight-theme", "glass-theme"],
  );
});
