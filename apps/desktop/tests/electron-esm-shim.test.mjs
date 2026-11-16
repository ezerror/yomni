import { expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveConfig } from "electron-vite";
import { build } from "vite";

it("keeps import-like dictionary tokens intact while shimming real entry and dynamic modules", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-electron-esm-shim-"));
  const mode = process.env.NODE_ENV;
  try {
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ type: "module" }),
    );
    await writeFile(
      join(root, "entry.mjs"),
      `
import { basename } from "node:path";
export const dictionary = ["\timport", " next token", "require("];
export const directory = basename(__dirname);
export const resolved = require.resolve("node:path");
export const load = () => import("./dynamic.mjs");
`,
    );
    await writeFile(
      join(root, "dynamic.mjs"),
      `
export const dictionary = ["\timport", " dynamic token"];
export const directory = __dirname;
`,
    );
    const configFile = join(root, "electron.vite.config.mjs");
    await writeFile(
      configFile,
      `export default { main: { build: {
      outDir: ${JSON.stringify(join(root, "dist"))}, emptyOutDir: true,
      rollupOptions: { input: ${JSON.stringify(join(root, "entry.mjs"))},
        output: { format: "es", entryFileNames: "entry.mjs", chunkFileNames: "[name].mjs" } }
    } } };`,
    );
    const { config } = await resolveConfig(
      { configFile, ignoreConfigWarning: true },
      "build",
    );
    await build({ ...config.main, logLevel: "silent" });
    const entry = await import(
      pathToFileURL(join(root, "dist/entry.mjs")).href
    );
    expect(entry.dictionary).toEqual(["\timport", " next token", "require("]);
    expect(entry.directory).toBe("dist");
    expect(entry.resolved).toBe("node:path");
    const dynamic = await entry.load();
    expect(dynamic.dictionary).toEqual(["\timport", " dynamic token"]);
    expect(dynamic.directory).toBe(join(root, "dist"));
  } finally {
    if (mode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = mode;
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
