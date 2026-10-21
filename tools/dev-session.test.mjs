import { writePluginPackage } from "./test-plugin-package.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

test("bridge uses the current bundle preparer, isolates fresh data, rebuilds SDK and closes live children", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-dev-session-"));
  const host = join(root, "modera");
  const app = join(host, "modera-app");
  const plugin = join(root, "plugins/pal-fixture");
  let child;
  let logs = "";
  try {
    for (const path of [
      join(host, "tools"),
      join(app, "core/packages/plugin-build/dist"),
      join(app, "core/packages/plugin-build/src"),
      join(app, "core/packages/plugin-sdk/src"),
      join(app, "core/packages/contracts/src"),
      plugin,
    ])
      await mkdir(path, { recursive: true });
    await cp(
      new URL("dev-session.mjs", import.meta.url),
      join(host, "tools/dev-session.mjs"),
    );
    await cp(
      new URL(
        "../modera-app/core/packages/plugin-build/src/plugin-source-directory.mjs",
        import.meta.url,
      ),
      join(app, "core/packages/plugin-build/src/plugin-source-directory.mjs"),
    );
    await writePluginPackage(plugin, { id: "pal.fixture" });
    await writeFile(
      join(host, "tools/bundled-plugins.mjs"),
      `export async function prepareBundledPlugins(ids, cache) { console.log(JSON.stringify({kind:'bundle',ids,cache})); return cache; }`,
    );
    const npm = join(root, "npm.mjs");
    await writeFile(
      npm,
      `
      const args=process.argv.slice(2); const name=args[1];
      if(name==='dev') { console.log(JSON.stringify({kind:'desktop',pid:process.pid,data:process.env.MODERA_DATA_DIR,bridge:process.env.MODERA_DEV_BRIDGE_DIR,plugins:process.env.MODERA_TRUSTED_CORE_PLUGINS_DIR,args})); setInterval(()=>{},1000); }
      else console.log(JSON.stringify({kind:name}));
    `,
    );
    await writeFile(
      join(app, "core/packages/plugin-build/dist/dev-live.mjs"),
      `console.log(JSON.stringify({kind:'live',pid:process.pid,session:process.env.MODERA_DEV_SESSION_ID})); process.on('message',m=>{if(m.type==='modera-dev-stop'){console.log(JSON.stringify({kind:'live-stopped'}));process.exit(0);}}); setInterval(()=>{},1000);`,
    );
    const entry = pathToFileURL(join(host, "tools/dev-session.mjs")).href;
    child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `process.argv=[process.execPath,${JSON.stringify(join(host, "tools/dev-session.mjs"))},'--fresh','--plugin','fixture']; await import(${JSON.stringify(entry)}); process.stdin.on('data',()=>{process.emit('SIGTERM');process.stdin.destroy();});`,
      ],
      {
        env: { ...process.env, npm_execpath: npm },
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    child.stdout.on("data", (data) => (logs += data));
    child.stderr.on("data", (data) => (logs += data));
    const entries = () =>
      logs
        .split(/\r?\n/)
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line));
    const wait = async (predicate) => {
      for (let n = 0; n < 120; n++) {
        if (predicate(entries())) return;
        await delay(100);
      }
      assert.fail(logs);
    };
    await wait(
      (items) =>
        items.some((item) => item.kind === "live") &&
        items.some((item) => item.kind === "desktop"),
    );
    const desktop = entries().find((item) => item.kind === "desktop");
    const bundle = entries().find((item) => item.kind === "bundle");
    assert.ok(desktop.data.startsWith(join(app, "artifacts/dev-profile-")));
    assert.equal(desktop.plugins, bundle.cache);
    assert.equal(bundle.cache, join(desktop.data, "core-plugins"));
    assert.equal(desktop.bridge, join(app, "artifacts/dev-bridge"));
    await writeFile(
      join(app, "core/packages/contracts/src/changed.ts"),
      "export {};\n",
    );
    await wait(
      (items) =>
        items.filter((item) => item.kind === "build:devkit").length === 2,
    );
    assert.equal(entries().filter((item) => item.kind === "desktop").length, 1);
    child.stdin.end("stop");
    await wait((items) => items.some((item) => item.kind === "live-stopped"));
    await new Promise((resolve, reject) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", resolve);
      setTimeout(() => reject(new Error(logs)), 5000).unref();
    });
    assert.equal(child.exitCode, 0, logs);
  } finally {
    child?.kill();
    await rm(root, { recursive: true, force: true });
  }
});
