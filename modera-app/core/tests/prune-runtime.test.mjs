import { test, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, access, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pruneRuntime } from "../tools/distribution/prune-runtime.mjs";

test("runtime pruning preserves current native files and directories, licenses and executable JS", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "modera-runtime-"));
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
