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
  mkdirSync(join(root, "glass-theme"));
  assert.deepEqual(
    developmentPluginDirectories(["filesystem", "glass-theme"], root),
    ["filesystem", "glass-theme"],
  );
});

test("development selection ignores retired experiments left in the cache", (t) => {
  const root = mkdtempSync(join(tmpdir(), "modera-dev-retired-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "starlight-theme"));
  mkdirSync(join(root, "genshin-theme"));
  assert.deepEqual(developmentPluginDirectories(["filesystem"], root), [
    "filesystem",
  ]);
});
