import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const cli = fileURLToPath(new URL("../bin/create.mjs", import.meta.url));
test("creates an independent package and never overwrites an existing target", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-create-"));
  try {
    const target = join(root, "my-plugin");
    execFileSync(process.execPath, [cli, target, "--id", "author.example"], {
      stdio: "pipe",
    });
    const pkg = JSON.parse(
      await readFile(join(target, "package.json"), "utf8"),
    );
    const manifest = JSON.parse(
      await readFile(join(target, "pal-manifest.json"), "utf8"),
    );
    assert.equal(pkg.pal.id, "author.example");
    assert.equal(pkg.exports, "./dist/index.cjs");
    assert.equal(manifest.id, undefined);
    assert.equal(manifest.tools[0].id, "author_example_hello");
    assert.equal(pkg.scripts.release, "npm publish");
    assert.ok(pkg.devDependencies["@pal/plugin-sdk"]);
    assert.match(
      await readFile(join(target, "ui/main.js"), "utf8"),
      /import \{ pal \} from "@pal\/plugin-sdk"/,
    );
    assert.equal(manifest.activationScope, "scoped");
    assert.equal(pkg.scripts.pack, "pal-plugin pack .");
    assert.equal(pkg.scripts.dev, "node tools/modera-dev.mjs");
    assert.match(
      await readFile(join(target, "tools/modera-dev.mjs"), "utf8"),
      /startPluginDev/,
    );
    assert.ok(
      Object.values(pkg.devDependencies).every(
        (value) => !value.includes("../"),
      ),
    );
    await writeFile(join(target, "keep.txt"), "original");
    assert.throws(() =>
      execFileSync(process.execPath, [cli, target], { stdio: "pipe" }),
    );
    assert.equal(await readFile(join(target, "keep.txt"), "utf8"), "original");
    const bad = join(root, "bad-plugin");
    assert.throws(() =>
      execFileSync(process.execPath, [cli, bad, "--id", "../invalid"], {
        stdio: "pipe",
      }),
    );
    await assert.rejects(readFile(join(bad, "package.json")));
    await mkdir(join(root, "empty-devkit"));
    assert.throws(() =>
      execFileSync(
        process.execPath,
        [cli, bad, "--devkit", join(root, "empty-devkit")],
        { stdio: "pipe" },
      ),
    );
    await assert.rejects(readFile(join(bad, "package.json")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("derives publisher namespace from the chosen GitHub repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-owner-"));
  try {
    for (const [name, repository, id] of [
      ["plugin-search", "modera-ai/plugin-search", "modera-ai.search"],
      ["plugin-chat", "SomeAuthor/plugin-chat", "someauthor.chat"],
    ]) {
      const target = join(root, name);
      execFileSync(
        process.execPath,
        [cli, target, "--repository", repository],
        { stdio: "pipe" },
      );
      assert.equal(
        JSON.parse(await readFile(join(target, "package.json"), "utf8")).pal.id,
        id,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
