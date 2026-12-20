import { copyFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));

// Host renderers are single-file factories. Bundle the optional readers as
// data-independent ESM assets so browsing a directory needs none of them.
const readers = {
  "pdf-reader":
    'export { getDocument, PDFWorker } from "pdfjs-dist/legacy/build/pdf.mjs";',
  "word-reader": 'export { default } from "mammoth";',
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
