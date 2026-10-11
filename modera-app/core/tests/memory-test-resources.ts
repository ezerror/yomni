import { pluginPath } from "../tools/workspace-paths.mjs";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
let ready: Promise<string> | undefined;
/**
 * Builds the memory plugin's worker into a throw-away resource directory so a
 * core test can load the plugin the way the application does.
 *
 * This deliberately duplicates `plugins/memory/tests/memory-test-resources.ts`:
 * the plugin's own suite and the host's integration suite must not import each
 * other's files, and the helper is small enough that two copies cost less than
 * a shared location neither side owns.
 */
export function memoryResources(): Promise<string> {
  return (ready ??= (async () => {
    const root = resolve("artifacts/memory-plugin-tests");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "worker-"));
    // The plugin loads its worker from `dist/`, the same place it keeps the
    // entry, so a stand-in resource path has to mirror that layout.
    const dist = join(directory, "dist");
    await mkdir(dist, { recursive: true });
    await build({
      entryPoints: [pluginPath("memory/src/database.worker.ts")],
      outfile: join(dist, "database.worker.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      packages: "external",
    });
    return directory;
  })());
}
