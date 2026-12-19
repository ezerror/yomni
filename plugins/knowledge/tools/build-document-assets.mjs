import { copyFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));

// The workbench is a single host renderer. Keep the large file readers out
// of its entry point, even when the bundler inlines dynamic imports.
const readers = {
  "pdf-reader":
    'export { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";',
  "word-reader": 'export { default } from "mammoth";',
  "sheet-reader": 'export { read, utils } from "xlsx";',
};
await Promise.all([
  copyFile(
    require.resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs"),
    new URL("../dist/ui/pdf.worker.js", import.meta.url),
  ),
  ...Object.entries(readers).map(([name, contents]) =>
    build({
      absWorkingDir: root,
      stdin: { contents, resolveDir: root },
      outfile: `dist/ui/${name}.js`,
      bundle: true,
      format: "esm",
      platform: "browser",
      minify: true,
    }),
  ),
]);
