import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inputFingerprint } from "./ensure-dev-assets.mjs";

test("development input fingerprint changes when nested sources change", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-dev-assets-"));
  try {
    await mkdir(join(root, "src", "nested"), { recursive: true });
    const file = join(root, "src", "nested", "entry.ts");
    await writeFile(file, "export const value = 1;\n");
    const first = await inputFingerprint(root, ["src"]);
    assert.equal(await inputFingerprint(root, ["src"]), first);
    await writeFile(file, "export const value = 2;\n");
    assert.notEqual(await inputFingerprint(root, ["src"]), first);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
