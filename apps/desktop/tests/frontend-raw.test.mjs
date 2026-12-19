import { test } from "vitest";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { runInNewContext } from "node:vm";
import { frontendAliases } from "../../../packages/plugin-build/src/frontend-aliases.mjs";
import { frontendRaw } from "../../../packages/plugin-build/src/frontend-raw.mjs";

test("compiler remains an executable Node CLI on Windows and Unix", async () => {
  const source = await readFile(
    new URL("../../../packages/plugin-build/src/build.mjs", import.meta.url),
    "utf8",
  );
  assert.ok(
    source.startsWith("#!/usr/bin/env node\n") ||
      source.startsWith("#!/usr/bin/env node\r\n"),
  );
});

test("inline workers select worker exports while keeping browser/default fallbacks and run without a DOM", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-worker-conditions-"));
  let thread;
  try {
    for (const [name, exports, files] of [
      [
        "conditioned",
        {
          worker: "./worker.js",
          browser: "./browser.js",
          default: "./default.js",
        },
        {
          "worker.js": 'export const choice = "worker";',
          "browser.js":
            'document.createElement("i"); export const choice = "browser";',
          "default.js": 'export const choice = "default";',
        },
      ],
      [
        "browser-fallback",
        { browser: "./browser.js", default: "./default.js" },
        {
          "browser.js": 'export default "browser-fallback";',
          "default.js": 'export default "wrong-default";',
        },
      ],
      [
        "default-fallback",
        { default: "./default.js" },
        {
          "default.js": 'export default "default-fallback";',
        },
      ],
    ]) {
      const directory = join(root, "node_modules", name);
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, "package.json"),
        JSON.stringify({ name, type: "module", exports }),
      );
      for (const [name, contents] of Object.entries(files))
        await writeFile(join(directory, name), contents);
    }
    await writeFile(join(root, "engine.js"), 'export default "local-engine";');
    const aliases = frontendAliases(root, { "optional-engine": "./engine.js" });
    await writeFile(
      join(root, "entry.worker.js"),
      `
      import { choice } from "conditioned";
      import engine from "optional-engine";
      import browser from "browser-fallback";
      import standard from "default-fallback";
      self.onmessage = ({ data }) => self.postMessage({ choice, browser, standard, engine, data, hasDocument: typeof document !== "undefined" });
    `,
    );
    const result = await build({
      stdin: {
        contents:
          'export { default as WorkerConstructor } from "./entry.worker.js?worker&inline"; export { choice } from "conditioned";',
        resolveDir: root,
      },
      bundle: true,
      write: false,
      format: "cjs",
      platform: "browser",
      logLevel: "silent",
      plugins: [frontendRaw(aliases), aliases],
    });
    let workerSource;
    let revoked = false;
    const module = { exports: {} };
    runInNewContext(result.outputFiles[0].text, {
      module,
      document: { createElement: () => ({}) },
      Worker: class {},
      Blob: class {
        constructor(parts) {
          workerSource = parts.join("");
        }
      },
      URL: {
        createObjectURL: () => "blob:fixture",
        revokeObjectURL: () => {
          revoked = true;
        },
      },
    });
    assert.equal(module.exports.choice, "browser");
    new module.exports.WorkerConstructor();
    assert.equal(revoked, true);
    thread = new Worker(
      `
      const { parentPort } = require("node:worker_threads");
      globalThis.self = globalThis;
      globalThis.postMessage = value => parentPort.postMessage(value);
      parentPort.on("message", data => globalThis.onmessage({ data }));
      ${workerSource}
    `,
      { eval: true },
    );
    const reply = once(thread, "message");
    thread.postMessage({ fixture: "ordered worker input" });
    assert.deepEqual((await reply)[0], {
      choice: "worker",
      browser: "browser-fallback",
      standard: "default-fallback",
      data: { fixture: "ordered worker input" },
      engine: "local-engine",
      hasDocument: false,
    });
  } finally {
    await thread?.terminate();
    await rm(root, { recursive: true, force: true });
  }
});
test("raw imports retain normal resolution and dependency checks", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-raw-"));
  try {
    await writeFile(join(root, "worker.js"), "self.postMessage('ready');");
    let checked = false;
    const result = await build({
      stdin: {
        contents: 'import text from "worker?raw"; export default text;',
        resolveDir: root,
      },
      bundle: true,
      write: false,
      format: "esm",
      logLevel: "silent",
      plugins: [
        frontendRaw(),
        {
          name: "dependency-check",
          setup(b) {
            b.onResolve({ filter: /^worker$/ }, () => {
              checked = true;
              return { path: join(root, "worker.js") };
            });
          },
        },
      ],
    });
    assert.equal(checked, true);
    const module = await import(
      "data:text/javascript;base64," +
        Buffer.from(result.outputFiles[0].text).toString("base64")
    );
    assert.equal(module.default, "self.postMessage('ready');");
    await assert.rejects(
      build({
        stdin: {
          contents: 'import text from "missing?raw";',
          resolveDir: root,
        },
        bundle: true,
        write: false,
        logLevel: "silent",
        plugins: [frontendRaw()],
      }),
      /Could not resolve/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
