import { resolve } from "node:path";
import { build } from "esbuild";
import type { Plugin } from "vite";

/**
 * Emits the main process's own background workers.
 *
 * Plugins used to be compiled here too, walking `core/packages/plugins/src`. They
 * are independent packages now: each one builds itself with
 * `core/tools/plugin-build/build.mjs` into its own `dist/` and `ui/`, and the host
 * loads them by scanning a plugins root. Nothing about a plugin belongs in the
 * application build.
 */
export function mainWorkers(): Plugin {
  return {
    name: "main-process-workers",
    async generateBundle() {
      const attachmentWorker = resolve(
        "core/apps/desktop/src/main/extensions/attachment-text.worker.ts",
      );
      this.addWatchFile(attachmentWorker);
      const attachment = await build({
        entryPoints: [attachmentWorker],
        bundle: true,
        write: false,
        platform: "node",
        format: "cjs",
        external: [
          "better-sqlite3",
          "pdfjs-dist",
          "node-pty",
          "@vscode/ripgrep",
          "esbuild",
        ],
      });
      for (const output of attachment.outputFiles)
        this.emitFile({
          type: "asset",
          fileName: "attachment-text.worker.cjs",
          source: output.contents,
        });
      const previewWorker = resolve(
        "core/apps/desktop/src/main/plugins/revision-preview.worker.ts",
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
        "core/apps/desktop/src/main/infrastructure/history-index.worker.ts",
      );
      this.addWatchFile(historyWorker);
      const bundle = await build({
        entryPoints: [historyWorker],
        bundle: true,
        write: false,
        platform: "node",
        format: "cjs",
        external: [
          "better-sqlite3",
          "pdfjs-dist",
          "node-pty",
          "@vscode/ripgrep",
          "esbuild",
        ],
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
