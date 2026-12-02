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
  const root = await mkdtemp(join(tmpdir(), "yomni-dev-session-"));
  const host = join(root, "yomni");
  const app = join(host, "apps/desktop");
  const plugin = join(host, "plugins/fixture");
  let child;
  let desktopWorkerPid;
  let logs = "";
  try {
    for (const path of [
      app,
      join(app, "src/main/infrastructure"),
      join(host, "tools"),
      join(host, "packages/plugin-build/dist"),
      join(host, "packages/plugin-build/src"),
      join(host, "packages/plugin-sdk/src"),
      join(host, "packages/contracts/src"),
      plugin,
    ])
      await mkdir(path, { recursive: true });
    await cp(
      new URL("dev-session.mjs", import.meta.url),
      join(host, "tools/dev-session.mjs"),
    );
    const developmentProfile =
      "src/main/infrastructure/development-profile.mjs";
    await cp(
      new URL(`../apps/desktop/${developmentProfile}`, import.meta.url),
      join(app, developmentProfile),
    );
    await cp(
      new URL(
        "../packages/plugin-build/src/plugin-source-directory.mjs",
        import.meta.url,
      ),
      join(host, "packages/plugin-build/src/plugin-source-directory.mjs"),
    );
    await writePluginPackage(plugin, { id: "yomni.fixture" });
    await writeFile(
      join(host, "tools/bundled-plugins.mjs"),
      `export async function prepareBundledPlugins(ids, cache) { console.log(JSON.stringify({kind:'bundle',ids,cache})); return cache; }`,
    );
    const npm = join(root, "npm.mjs");
    await writeFile(
      npm,
      `
      import { spawn } from 'node:child_process';
      const args=process.argv.slice(2); const name=args[1];
      if(name==='dev') {
        const worker=process.platform==='win32' ? spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {stdio:'inherit',windowsHide:true}) : undefined;
        console.log(JSON.stringify({kind:'desktop',pid:process.pid,workerPid:worker?.pid,data:process.env.YOMNI_DATA_DIR,bridge:process.env.YOMNI_DEV_BRIDGE_DIR,plugins:process.env.YOMNI_TRUSTED_CORE_PLUGINS_DIR,args})); setInterval(()=>{},1000);
      }
      else console.log(JSON.stringify({kind:name}));
    `,
    );
    await writeFile(
      join(host, "packages/plugin-build/dist/dev-live.mjs"),
      `console.log(JSON.stringify({kind:'live',pid:process.pid,session:process.env.YOMNI_DEV_SESSION_ID})); process.on('message',m=>{if(m.type==='yomni-dev-stop'){console.log(JSON.stringify({kind:'live-stopped'}));process.exit(0);}}); setInterval(()=>{},1000);`,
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
        env: {
          ...process.env,
          npm_execpath: npm,
          HOME: root,
          USERPROFILE: root,
        },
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
    desktopWorkerPid = desktop.workerPid;
    const bundle = entries().find((item) => item.kind === "bundle");
    assert.ok(desktop.data.startsWith(join(app, "artifacts/dev-profile-")));
    assert.equal(desktop.plugins, bundle.cache);
    assert.equal(bundle.cache, join(desktop.data, "core-plugins"));
    assert.equal(desktop.bridge, join(app, "artifacts/dev-bridge"));
    await writeFile(
      join(host, "packages/contracts/src/changed.ts"),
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
    if (process.platform === "win32") {
      assert.ok(desktopWorkerPid);
      assert.throws(() => process.kill(desktopWorkerPid, 0), { code: "ESRCH" });
      desktopWorkerPid = undefined;
    }
  } finally {
    child?.kill();
    if (desktopWorkerPid) {
      try {
        process.kill(desktopWorkerPid);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    await rm(root, { recursive: true, force: true });
  }
});
