import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const plugins = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../plugins",
);
test("independent development entrypoints resolve the host and forward arguments", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-dev-entrypoints-"));
  try {
    await mkdir(join(root, "tools"));
    await writeFile(
      join(root, "tools/plugin-dev.mjs"),
      "export async function startPluginDev(plugin, host, options) { console.log(JSON.stringify({ plugin, host, args: options.args })); }",
    );
    const directories = (await readdir(plugins)).filter(
      (name) =>
        /^(?:plugin|pal)-/.test(name) &&
        existsSync(join(plugins, name, "package.json")),
    );
    assert.ok(directories.length > 0);
    const run = (name, args, extra = {}) =>
      spawnSync(
        process.execPath,
        [
          join(
            plugins,
            name,
            existsSync(join(plugins, name, "tools/pal-dev.mjs"))
              ? "tools/pal-dev.mjs"
              : "tools/modera-dev.mjs",
          ),
          ...args,
        ],
        {
          cwd: join(plugins, name),
          encoding: "utf8",
          windowsHide: true,
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(
                ([key]) => key.toLowerCase() !== "npm_config_host",
              ),
            ),
            MODERA_HOST_WORKSPACE: root,
            ...extra,
          },
        },
      );
    for (const name of directories) {
      const pkg = JSON.parse(
        await readFile(join(plugins, name, "package.json"), "utf8"),
      );
      if (!pkg.scripts?.dev) continue;
      assert.equal(
        pkg.scripts.dev,
        `node tools/${existsSync(join(plugins, name, "tools/pal-dev.mjs")) ? "pal-dev" : "modera-dev"}.mjs`,
        name,
      );
      const result = run(name, ["--forward"]);
      assert.equal(result.status, 0, `${name}: ${result.stderr}`);
      assert.deepEqual(JSON.parse(result.stdout), {
        plugin: join(plugins, name),
        host: root,
        args: ["--forward"],
      });
    }
    const name = directories.find((name) =>
      existsSync(join(plugins, name, "tools/modera-dev.mjs")),
    );
    for (const [args, env] of [
      [["--host", root, "--forward"], {}],
      [["--forward"], { npm_config_host: root }],
      [[root, "--forward"], { npm_config_host: "true" }],
    ]) {
      const result = run(name, args, env);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout).args, ["--forward"]);
      assert.equal(JSON.parse(result.stdout).host, root);
    }
    for (const [args, env] of [
      [["--host"], {}],
      [[], { npm_config_host: "true" }],
    ]) {
      const result = run(name, args, env);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /--host requires a workspace path/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
