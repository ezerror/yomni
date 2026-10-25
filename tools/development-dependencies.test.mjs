import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { linkDevelopmentDependencies } from "../packages/plugin-build/src/development-dependencies.mjs";

test("development snapshots retain local overrides and hoisted dependencies", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-hoisted-"));
  try {
    const source = join(root, "plugins/example");
    const target = join(root, "snapshot/node_modules");
    for (const [path, content] of [
      ["node_modules/@sample/shared/value", "root"],
      ["node_modules/flat/value", "hoisted"],
      ["plugins/example/node_modules/@sample/shared/value", "local"],
      ["packages/sdk/value", "live"],
    ]) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    await linkDevelopmentDependencies(source, root, target, {
      "@anypal/plugin-sdk": join(root, "packages/sdk"),
    });
    assert.equal(
      await readFile(join(target, "@sample/shared/value"), "utf8"),
      "local",
    );
    assert.equal(await readFile(join(target, "flat/value"), "utf8"), "hoisted");
    assert.equal(
      await readFile(join(target, "@anypal/plugin-sdk/value"), "utf8"),
      "live",
    );
    assert.equal(
      await readFile(join(root, "node_modules/@sample/shared/value"), "utf8"),
      "root",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
