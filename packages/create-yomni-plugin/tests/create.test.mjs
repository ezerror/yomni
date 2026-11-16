import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const cli = fileURLToPath(new URL("../bin/create.mjs", import.meta.url));
test("creates an independent package and never overwrites an existing target", async () => {
  const help = execFileSync(process.execPath, [cli, "--help"], {
    encoding: "utf8",
  });
  assert.match(help, /npm create yomni-plugin@latest/);
  assert.doesNotMatch(help, /npm create yomni-plugin/);
  const root = await mkdtemp(join(tmpdir(), "yomni-create-"));
  try {
    const target = join(root, "my-plugin");
    execFileSync(process.execPath, [cli, target, "--id", "author.example"], {
      stdio: "pipe",
    });
    const pkg = JSON.parse(
      await readFile(join(target, "package.json"), "utf8"),
    );
    const manifest = JSON.parse(
      await readFile(join(target, "yomni-manifest.json"), "utf8"),
    );
    assert.equal(pkg.yomni.id, "author.example");
    assert.equal(pkg.exports, "./dist/index.cjs");
    assert.equal(manifest.id, undefined);
    assert.equal(manifest.tools[0].id, "author_example_hello");
    assert.equal(pkg.scripts.release, "npm publish");
    assert.ok(pkg.devDependencies["@yomni/plugin-sdk"]);
    for (const name of ["contracts", "plugin-sdk", "plugin-build"])
      assert.equal(pkg.devDependencies[`@yomni/${name}`], "0.1.0");
    await assert.rejects(readFile(join(target, "vendor")));
    assert.match(
      await readFile(join(target, "ui/main.js"), "utf8"),
      /import \{ yomni \} from "@yomni\/plugin-sdk"/,
    );
    assert.equal(Object.hasOwn(manifest, "activationScope"), false);
    assert.equal(pkg.scripts.pack, "yomni-plugin pack .");
    assert.equal(pkg.scripts.dev, "node tools/yomni-dev.mjs");
    assert.match(
      await readFile(join(target, "tools/yomni-dev.mjs"), "utf8"),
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
  const root = await mkdtemp(join(tmpdir(), "yomni-owner-"));
  try {
    for (const [name, repository, id] of [
      ["plugin-search", "example-org/plugin-search", "example-org.search"],
      ["plugin-chat", "SomeAuthor/plugin-chat", "someauthor.chat"],
    ]) {
      const target = join(root, name);
      execFileSync(
        process.execPath,
        [cli, target, "--repository", repository],
        { stdio: "pipe" },
      );
      assert.equal(
        JSON.parse(await readFile(join(target, "package.json"), "utf8")).yomni.id,
        id,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("generated development launcher uses the installed SDK and explicit workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-dev-launcher-"));
  try {
    const target = join(root, "my-plugin");
    execFileSync(process.execPath, [cli, target], { stdio: "pipe" });
    const launcher = join(target, "tools/yomni-dev.mjs");
    assert.throws(
      () =>
        execFileSync(process.execPath, [launcher], {
          cwd: target,
          env: { ...process.env, YOMNI_HOST_WORKSPACE: "" },
          stdio: "pipe",
        }),
      /Pass --host <Yomni workspace>/,
    );
    const compiler = join(target, "node_modules/@yomni/plugin-build");
    await mkdir(join(compiler, "dist"), { recursive: true });
    await writeFile(
      join(compiler, "package.json"),
      JSON.stringify({
        name: "@yomni/plugin-build",
        type: "module",
        exports: "./dist/build.mjs",
      }),
    );
    await writeFile(join(compiler, "dist/build.mjs"), "export {};\n");
    await writeFile(
      join(compiler, "dist/dev.mjs"),
      "export async function startPluginDev(plugin, host, options) { console.log(JSON.stringify({ plugin, host, options })); }\n",
    );
    const output = execFileSync(
      process.execPath,
      [launcher, "--host", root, "--user-dir", "profile"],
      {
        cwd: target,
        encoding: "utf8",
        stdio: "pipe",
      },
    );
    assert.deepEqual(JSON.parse(output), {
      plugin: target,
      host: root,
      options: { args: ["--user-dir", "profile"] },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
