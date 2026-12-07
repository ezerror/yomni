import { resolve } from "node:path";
import { build } from "esbuild";
import type { Plugin } from "vite";

/**
 * Emits the main process's own background workers.
 *
 * Plugin packages compile through @yomni/plugin-build and provide their own
 * distribution entries. The application build emits only its runtime workers;
 * bundled plugin artifacts are selected and verified by the package lock.
 */
export function mainWorkers(): Plugin {
  return {
    name: "main-process-workers",
    async generateBundle() {
      const previewWorker = resolve(
        "src/main/plugins/revision-preview.worker.ts",
      );
      this.addWatchFile(previewWorker);
      const preview = await build({
        entryPoints: [previewWorker],
        bundle: true,
        external: ["esbuild"],
        write: false,
        platform: "node",
        format: "cjs",
        tsconfig: resolve("tsconfig.json"),
      });
      for (const output of preview.outputFiles)
        this.emitFile({
          type: "asset",
          fileName: "revision-preview.worker.cjs",
          source: output.contents,
        });
    },
  };
}
