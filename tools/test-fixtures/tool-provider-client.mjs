import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

let fixture;
/** Node test runner entry for the same source-function protocol fixture used by Vitest. */
async function load() {
  fixture ??= (async () => {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
    const directory = resolve(root, "artifacts/test-fixtures");
    await mkdir(directory, { recursive: true });
    const filename = resolve(directory, `tool-provider-${process.pid}.cjs`);
    const bundle = await build({
      entryPoints: [
        resolve(root, "tools/test-fixtures/tool-provider-client.ts"),
      ],
      bundle: true,
      platform: "node",
      format: "cjs",
      write: false,
    });
    await writeFile(filename, bundle.outputFiles[0].contents);
    return createRequire(import.meta.url)(filename);
  })();
  return fixture;
}
export async function toolProviderFixture(...args) {
  return (await load()).toolProviderFixture(...args);
}
export async function readPluginManifest(...args) {
  return (await load()).readPluginManifest(...args);
}
