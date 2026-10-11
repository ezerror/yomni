import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

// Run with packaged Electron in Node mode and an external cwd, no checkout imports.
const [worker, compiler] = process.argv.slice(2);
const { buildCandidate } = await import(pathToFileURL(compiler).href);
const root = await mkdtemp(join(tmpdir(), "modera-packaged-preview-"));
const artifact = join(root, "artifact");
const storage = join(root, "storage");
await mkdir(storage, { recursive: true });
const files = await buildCandidate({
  "plugin.json": JSON.stringify({
    apiVersion: 1,
    id: "test.packaged-preview",
    name: "Preview",
    version: "1",
    main: "dist/index.cjs",
    permissions: [],
  }),
  "src/index.ts":
    "export const activate = () => ({}); export const deactivate = () => {};",
});
for (const [path, value] of Object.entries(files)) {
  await mkdir(dirname(join(artifact, path)), { recursive: true });
  await writeFile(join(artifact, path), value);
}
const digest = createHash("sha256")
  .update(
    JSON.stringify(
      Object.fromEntries(
        Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
    ),
  )
  .digest("hex");
const result = await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [worker], {
    cwd: root,
    windowsHide: true,
    env: {
      ELECTRON_RUN_AS_NODE: "1",
      SystemRoot: process.env.SystemRoot,
      TEMP: root,
      TMP: root,
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let response;
  let output = "";
  const timer = setTimeout(() => {
    child.kill();
    reject(new Error("Packaged preview timeout: " + output));
  }, 10000);
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  child.on("message", (value) => {
    response = value;
  });
  child.once("error", (error) => {
    clearTimeout(timer);
    reject(error);
  });
  child.once("exit", (code) => {
    clearTimeout(timer);
    code === 0 ? resolve(response) : reject(new Error(output));
  });
  child.send({ artifact, digest, storage });
});
assert.equal(result?.passed, true, JSON.stringify(result));
console.log(
  JSON.stringify({
    passed: true,
    root,
    worker,
    compiler,
    electron: process.versions.electron,
    node: process.versions.node,
  }),
);
