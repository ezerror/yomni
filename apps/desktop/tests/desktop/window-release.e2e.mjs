import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { build } from "esbuild";
const require = createRequire(import.meta.url);
const directory = await mkdtemp(resolve("artifacts/desktop/window-release-"));
const source = join(directory, "runner.ts"),
  runner = join(directory, "runner.cjs");
await writeFile(
  source,
  `
import { app, BrowserWindow, protocol, dialog } from "electron";
import { writeFileSync } from "node:fs";
import { PluginWindowHost } from ${JSON.stringify(resolve("src/main/platform/plugin-window-host.ts"))};
import { PLATFORM_MAIN_WINDOW_SLOT } from "@yomni/contracts/platform-window";
const output = process.env.YOMNI_RELEASE_RESULT!, mode = process.env.YOMNI_RELEASE_MODE!;
const errors: string[] = [];
const record = (error: any) => { errors.push(error?.stack ?? String(error)); };
process.on("uncaughtException", record); process.on("unhandledRejection", record);
dialog.showErrorBox = (title, message) => record(title + ": " + message);
app.on("window-all-closed", () => {});
protocol.registerSchemesAsPrivileged([{ scheme: "yomni-application", privileges: { standard: true, secure: true } }]);
app.whenReady().then(async () => {
 const owner = new AbortController();
 const frontend = { owner: "example.lifecycle", frontend: "main", entry: "index.html", signal: owner.signal, read: async () => ({ body: Buffer.from("<!doctype html><p>Lifecycle</p>"), mime: "text/html" }) };
 const host = new PluginWindowHost({ select: () => frontend, frontend: () => frontend, handle: async () => { throw new Error("Not used"); }, changed: () => () => {} });
 const window = new BrowserWindow({ show: false });
 const loaded = new Promise<void>(resolve => window.webContents.once("did-finish-load", () => resolve()));
 host.attach(window, PLATFORM_MAIN_WINDOW_SLOT); await loaded;
 const contents = window.webContents, signal = host.signal(contents);
 const finish = () => writeFileSync(output, JSON.stringify({ mode, errors, released: signal.aborted }));
 app.on("quit", finish);
 if (mode === "quit") { app.quit(); return; }
 if (mode === "exit") { app.exit(0); return; }
 if (mode === "child") {
   const child = new BrowserWindow({ show: false }); await host.loadChild(window, child, "popup");
   const childSignal = host.signal(child.webContents); child.destroy();
   if (!childSignal.aborted) throw new Error("Child page not released");
 }
 if (mode === "destroy") window.destroy(); else window.close();
 owner.abort();
 if (host.signal(contents) !== signal) throw new Error("Released page signal lost");
 host.dispose(); finish(); app.quit();
}).catch(error => { record(error); writeFileSync(output, JSON.stringify({ errors })); app.exit(1); });
`,
);
await build({
  entryPoints: [source],
  outfile: runner,
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  target: "node22",
});
const results = [];
for (const mode of ["close", "destroy", "quit", "exit", "child"]) {
  const output = join(directory, mode + ".json"),
    profile = join(directory, mode);
  await mkdir(profile);
  let stderr = "";
  const env = {
    ...process.env,
    YOMNI_RELEASE_RESULT: output,
    YOMNI_RELEASE_MODE: mode,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise((resolveExit, reject) => {
    const child = spawn(
      require("electron"),
      [runner, "--user-data-dir=" + profile],
      { env, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
    );
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error(mode + " did not exit"));
    }, 20000);
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      resolveExit(code);
    });
  });
  assert.equal(code, 0, stderr);
  const result = JSON.parse(await readFile(output, "utf8"));
  assert.deepEqual(result.errors, [], JSON.stringify(result));
  assert.equal(result.released, true, mode);
  assert.doesNotMatch(
    stderr,
    /Uncaught Exception|Object has been destroyed|A JavaScript error/,
  );
  results.push(result);
}
await writeFile(
  join(directory, "result.json"),
  JSON.stringify(results, null, 2),
);
console.log(
  JSON.stringify(
    { directory, modes: results.map((item) => item.mode), passed: true },
    null,
    2,
  ),
);
