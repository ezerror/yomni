import { resolve } from "node:path";
import { build } from "esbuild";
import type { Plugin } from "vite";

/**
 * Emits the main process's own background workers.
 *
 * Plugin packages compile through @anypal/plugin-build and provide their own
 * distribution entries. The application build emits only its runtime workers;
 * bundled plugin artifacts are selected and verified by the package lock.
 */
export function mainWorkers(): Plugin {
  return {
    name: "main-process-workers",
    async generateBundle() {
      const attachmentWorker = resolve(
        "src/main/extensions/attachment-text.worker.ts",
      );
      this.addWatchFile(attachmentWorker);
      const attachment = await build({
        entryPoints: [attachmentWorker],
        bundle: true,
        write: false,
        platform: "node",
        format: "cjs",
        packages: "external",
      });
      for (const output of attachment.outputFiles)
        this.emitFile({
          type: "asset",
          fileName: "attachment-text.worker.cjs",
          source: output.contents,
        });
      const previewWorker = resolve(
        "src/main/plugins/revision-preview.worker.ts",
      );
      this.addWatchFile(previewWorker);
      const preview = await build({
        entryPoints: [previewWorker],
        bundle: true,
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
      const historyWorker = resolve(
        "src/main/infrastructure/history-index.worker.ts",
      );
      this.addWatchFile(historyWorker);
      const bundle = await build({
        entryPoints: [historyWorker],
        bundle: true,
        write: false,
        platform: "node",
        format: "cjs",
        packages: "external",
      });
      for (const output of bundle.outputFiles)
        this.emitFile({
          type: "asset",
          fileName: "history-index.worker.cjs",
          source: output.contents,
        });
    },
  };
}
