import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const artifacts = join(
  root,
  "apps/desktop/artifacts/desktop",
  `native-runtime-${Date.now()}`,
);
await mkdir(join(artifacts, "profile"), { recursive: true });
const entries = {
  "history-client": "plugins/history-search/src/history-index-client.ts",
  "history-worker": "plugins/history-search/src/history-index.worker.ts",
  "process-adapter": "apps/desktop/src/main/processes/process-adapter.ts",
};
for (const [name, source] of Object.entries(entries))
  await build({
    entryPoints: [join(root, source)],
    outfile: join(artifacts, `${name}.cjs`),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["better-sqlite3", "node-pty"],
    alias: Object.fromEntries(
      ["workspace-process", "workspace-path", "workspace-transport"].map(
        (name) => [
          `@yomni/plugin-sdk/${name}`,
          join(root, "packages/plugin-sdk/src", `${name}.ts`),
        ],
      ),
    ),
    logLevel: "error",
  });
const require = createRequire(import.meta.url);
const env = { ...process.env };
env.YOMNI_NATIVE_EXPECTED_ELECTRON ??= "44.10.2";
env.YOMNI_NATIVE_EXPECTED_NODE ??= "24.22.2";
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(
  (process.env.YOMNI_NATIVE_ELECTRON ?? process.env.PAL_NATIVE_ELECTRON) ||
    require("electron"),
  [join(here, "native-runtime-probe.cjs"), artifacts],
  { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
);
let logs = "";
child.stdout.on("data", (data) => (logs += data));
child.stderr.on("data", (data) => (logs += data));
const timeout = setTimeout(() => child.kill(), 45000);
try {
  const code = await new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", done);
  });
  const result = JSON.parse(
    await readFile(join(artifacts, "result.json"), "utf8"),
  );
  result.processExitCode = code;
  result.runtimeDiagnostics = logs.trim();
  result.residualPids = result.ptyPids.filter((pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  assert.equal(code, 0);
  assert.equal(result.passed, true);
  assert.deepEqual(result.residualPids, []);
  console.log(JSON.stringify({ artifacts, ...result }));
} finally {
  clearTimeout(timeout);
  await writeFile(join(artifacts, "host.log"), logs);
}
