import { afterEach, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, isAbsolute } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const tools = new URL("../../../tools/bundled-plugins.mjs", import.meta.url)
  .href;
const roots = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    const inside = relative(tmpdir(), root);
    if (!inside || inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Unsafe bundle fixture cleanup");
    await rm(root, { recursive: true, force: true });
  }
});

function tool(code, ...args) {
  return run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      "import * as bundle from " + JSON.stringify(tools) + ";\n" + code,
      ...args,
    ],
    {
      windowsHide: true,
      env: { ...process.env, YOMNI_PLUGIN_PREPARE_OFFLINE: "1" },
    },
  );
}

const sync = (directory, root) =>
  tool(
    'await bundle.syncBundledPlugin(process.argv[1], { repository: "fixture", commit: "test", dirty: false }, [], process.argv[2]);',
    directory,
    root,
  );

async function fixture(directory, name) {
  await mkdir(directory);
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      name: "yomni-sync-test-" + name,
      version: "1.0.0",
      type: "commonjs",
      exports: "./index.cjs",
      files: ["index.cjs", "yomni-manifest.json"],
      yomni: {
        id: "yomni." + name,
        apiVersion: 1,
        runtime: "node",
        manifest: "./yomni-manifest.json",
      },
    }),
  );
  await writeFile(
    join(directory, "yomni-manifest.json"),
    JSON.stringify({ title: name, permissions: [] }),
  );
  await writeFile(
    join(directory, "index.cjs"),
    "exports.activate = async () => ({})",
  );
}

it("keeps concurrent sync updates and allows readers to finish with a previous lock", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "yomni-bundle-sync-"));
  roots.push(temporary);
  const root = join(temporary, "plugin-packages");
  const cache = join(temporary, "cache");
  const lock = join(root, "lock.json");
  const alpha = join(temporary, "alpha");
  const beta = join(temporary, "beta");
  await mkdir(root);
  await writeFile(lock, JSON.stringify({ format: 2, plugins: [] }));
  await Promise.all([fixture(alpha, "sync-alpha"), fixture(beta, "sync-beta")]);

  await sync(alpha, root);
  const previous = await readFile(lock, "utf8");
  const original = JSON.parse(previous).plugins[0];
  await writeFile(
    join(alpha, "index.cjs"),
    "exports.activate = async () => ({ changed: true })",
  );
  await Promise.all([sync(alpha, root), sync(beta, root)]);
  const current = JSON.parse(await readFile(lock, "utf8"));
  expect(current.plugins.map((item) => item.id)).toEqual([
    "yomni.sync-alpha",
    "yomni.sync-beta",
  ]);
  expect(current.plugins[0].package).not.toBe(original.package);

  // Each subprocess starts from a cold cache and uses the same already-read inventory.
  const verify = (snapshot) =>
    tool(
      'console.log(await bundle.unpackBundledSnapshot(process.argv[1], process.argv[2], "0.1.2", JSON.parse(process.argv[3])));',
      root,
      cache,
      snapshot,
    );
  const readers = await Promise.all([verify(previous), verify(previous)]);
  const [first, second] = readers.map((result) => result.stdout.trim());
  expect(first).toBe(second);
  expect(dirname(first)).toBe(cache);
  await expect(
    readFile(join(first, "sync-alpha", "index.cjs"), "utf8"),
  ).resolves.toBe("exports.activate = async () => ({})");

  const latest = (await verify(JSON.stringify(current))).stdout.trim();
  await expect(
    readFile(join(latest, "sync-alpha", "index.cjs"), "utf8"),
  ).resolves.toBe("exports.activate = async () => ({ changed: true })");
  await expect(
    readFile(join(latest, "sync-beta", "index.cjs"), "utf8"),
  ).resolves.toBe("exports.activate = async () => ({})");
}, 90_000);
