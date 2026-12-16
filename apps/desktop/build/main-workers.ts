import { basename, resolve } from "node:path";
import { build } from "esbuild";
import type { Plugin } from "vite";

/**
 * Emits the main process's own background workers.
 *
 * Plugin packages compile through @yomni/plugin-build and provide their own
 * distribution entries. The application build emits only its runtime workers;
 * bundled plugin artifacts are selected and verified by the package lock.
 */
export function bundleMainWorkers() {
  return build({
    entryPoints: [
      resolve("src/main/plugins/revision-preview.worker.ts"),
      resolve("src/main/processes/pty-host.worker.ts"),
    ],
    bundle: true,
    outdir: "out/main",
    outbase: "src/main",
    entryNames: "[name]",
    outExtension: { ".js": ".cjs" },
    external: ["esbuild", "node-pty"],
    metafile: true,
    write: false,
    platform: "node",
    format: "cjs",
    tsconfig: resolve("tsconfig.json"),
  });
}

export function mainWorkers(): Plugin {
  return {
    name: "main-process-workers",
    async generateBundle() {
      const workers = await bundleMainWorkers();
      for (const path of Object.keys(workers.metafile.inputs))
        this.addWatchFile(resolve(path));
      for (const output of workers.outputFiles)
        this.emitFile({
          type: "asset",
          fileName: basename(output.path),
          source: output.contents,
        });
    },
  };
}
