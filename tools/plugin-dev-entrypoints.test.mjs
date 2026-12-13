import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(workspace, "packages/plugin-build/src/dev.mjs");
test("external compiler CLI resolves the requested host and forwards development arguments", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-dev-entrypoints-"));
  try {
    const host = join(root, "host"),
      plugin = join(root, "external");
    await mkdir(join(host, "tools"), { recursive: true });
    await mkdir(plugin);
    const linkedCompiler = join(root, "linked-compiler");
    await symlink(
      dirname(cli),
      linkedCompiler,
      process.platform === "win32" ? "junction" : "dir",
    );
    await writeFile(
      join(host, "tools/plugin-dev.mjs"),
      "export async function startPluginDev(plugin, host, options) { console.log(JSON.stringify({ plugin, host, args: options.args })); }",
    );
    for (const [args, extra] of [
      [["--host", host, "--forward"], {}],
      [["--forward"], { YOMNI_HOST_WORKSPACE: host }],
      [["--forward"], { npm_config_host: host }],
      [[host, "--forward"], { npm_config_host: "true" }],
    ]) {
      const result = spawnSync(process.execPath, [cli, ...args], {
        cwd: plugin,
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          YOMNI_HOST_WORKSPACE: "",
          npm_config_host: "",
          ...extra,
        },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {
        plugin,
        host,
        args: ["--forward"],
      });
    }
    const invalid = spawnSync(process.execPath, [cli, "--host"], {
      cwd: plugin,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /--host requires a workspace path/);
    const linked = spawnSync(
      process.execPath,
      [join(linkedCompiler, "dev.mjs"), "--host", host],
      {
        cwd: plugin,
        encoding: "utf8",
        windowsHide: true,
      },
    );
    assert.equal(linked.status, 0, linked.stderr);
    assert.equal(JSON.parse(linked.stdout).plugin, plugin);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("built-in plugins use the shared workspace developer entry", async () => {
  const plugins = join(workspace, "plugins");
  for (const entry of await readdir(plugins, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const root = join(plugins, entry.name);
    const manifest = join(root, "package.json");
    // Removed workspaces can leave ignored build output on developer machines.
    if (!existsSync(manifest) && !existsSync(join(root, "yomni-manifest.json")))
      continue;
    const pkg = JSON.parse(await readFile(manifest, "utf8"));
    if (pkg.scripts?.dev)
      assert.equal(
        pkg.scripts.dev,
        `node ../../tools/workspace.mjs dev --plugin ${entry.name}`,
      );
  }
});

test("ordinary development uses locked plugins while explicit plugin development selects source", () => {
  const run = (...args) => {
    const result = spawnSync(
      process.execPath,
      [join(workspace, "tools/workspace.mjs"), "dev", ...args, "--dry-run"],
      {
        cwd: workspace,
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          npm_execpath: process.execPath,
          npm_config_plugin: "",
          npm_config_user_dir: "",
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(run().mode, "bundled");
  const one = run("--plugin", "agent-support");
  assert.equal(one.id, "yomni.agent-support");
  assert.equal(one.directory, join(workspace, "plugins", "agent-support"));
  const all = run("--plugin", "all");
  assert.ok(all.plugins.length > 1);
  assert.ok(all.plugins.some((plugin) => plugin.id === one.id));
});
