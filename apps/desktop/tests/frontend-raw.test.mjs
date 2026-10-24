import { test } from "vitest";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
test("raw imports retain normal resolution and dependency checks", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-raw-"));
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
