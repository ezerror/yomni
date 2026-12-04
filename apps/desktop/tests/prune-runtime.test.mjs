import { test, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, access, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  pruneBundledPluginRuntime,
  pruneRuntime,
} from "../tools/distribution/prune-runtime.mjs";

test("runtime pruning preserves current native files and directories, licenses and executable JS", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "yomni-runtime-"));
  const root = join(temporary, "staging", "app", "node_modules");
  const target = `${process.platform}-${process.arch}`;
  const kept = [
    `better-sqlite3/prebuilds/${target}.node`,
    `node-pty/prebuilds/${target}/conpty.node`,
    `node-pty/prebuilds/${target}/conpty.dll`,
    "node-pty/LICENSE",
    "node-pty/lib/index.js",
  ];
  const removed = [
    "electron/dist/electron.exe",
    "electron/index.js",
    "better-sqlite3/prebuilds/unused.node",
    "node-pty/prebuilds/unused/conpty.node",
    "node-pty/third_party/compiler.cpp",
    "node-pty/lib/index.js.map",
    "node-pty/lib/index.d.ts",
    ...(process.platform === "win32"
      ? [`node-pty/prebuilds/${target}/conpty.pdb`]
      : []),
  ];
  try {
    for (const file of [...kept, ...removed]) {
      const path = join(root, file);
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(path, "fixture");
    }
    await pruneRuntime(root);
    for (const file of kept)
      await expect(access(join(root, file))).resolves.toBeUndefined();
    for (const file of removed)
      await expect(access(join(root, file))).rejects.toThrow();
    await expect(pruneRuntime(temporary)).rejects.toThrow("staging");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("bundled plugin pruning keeps exported maps, declaration files and the SQLite target", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "yomni-bundled-runtime-"));
  const root = join(temporary, "staging", "resources", "plugins");
  const pdf = "filesystem/node_modules/pdfjs-dist";
  const pi = "pi-agent/node_modules/@earendil-works/pi-coding-agent";
  const sqlite = "history-search/node_modules/better-sqlite3";
  const kept = {
    [`${pdf}/package.json`]: JSON.stringify({
      name: "pdfjs-dist",
      main: "./dist/main.mjs",
      exports: { "./preview/*": "./dist/preview-*.mjs.map" },
    }),
    [`${pdf}/dist/main.mjs`]: "//# sourceMappingURL=main.mjs.map",
    [`${pdf}/dist/preview-page.mjs`]:
      "//# sourceMappingURL=preview-page.mjs.map",
    [`${pdf}/dist/preview-page.mjs.map`]: "fixture",
    [`${pdf}/dist/manifest.js.map`]: "fixture",
    [`${pdf}/dist/main.d.mts`]: "fixture",
    [`${pi}/package.json`]: JSON.stringify({
      name: "@earendil-works/pi-coding-agent",
      exports: { "./trace": "./trace.js.map" },
    }),
    [`${pi}/trace.js`]: "//# sourceMappingURL=trace.js.map",
    [`${pi}/trace.js.map`]: "fixture",
    [`${pi}/index.d.ts`]: "fixture",
    [`${pi}/index.d.ts.map`]: "fixture",
    "other/node_modules/map-assets/index.js":
      "//# sourceMappingURL=index.js.map",
    "other/node_modules/map-assets/index.js.map": "fixture",
    [`${sqlite}/lib/index.js`]: "fixture",
    [`${sqlite}/LICENSE`]: "fixture",
    [`${sqlite}/prebuilds/win32-x64.node`]: "fixture",
  };
  const removed = [
    `${pdf}/dist/main.mjs.map`,
    `${sqlite}/prebuilds/win32-arm64.node`,
    `${sqlite}/prebuilds/linuxmusl-x64.node`,
    `${sqlite}/deps/sqlite3/sqlite3.c`,
    `${sqlite}/src/better_sqlite3.cpp`,
    `${sqlite}/binding.gyp`,
  ];
  try {
    for (const [file, contents] of [
      ...Object.entries(kept),
      ...removed.map((file) => [file, "fixture"]),
    ]) {
      const path = join(root, file);
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(path, contents);
    }
    await pruneBundledPluginRuntime(root, "win32-x64");
    for (const file of Object.keys(kept))
      await expect(access(join(root, file))).resolves.toBeUndefined();
    for (const file of removed)
      await expect(access(join(root, file))).rejects.toThrow();

    await pruneBundledPluginRuntime(root, "win32-arm64");
    await expect(
      access(join(root, sqlite, "prebuilds/win32-x64.node")),
    ).resolves.toBeUndefined();
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
