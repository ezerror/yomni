import { build } from "esbuild";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, resolve, join, relative, sep } from "node:path";

const root = resolve(import.meta.dirname, "..");
const result = await build({
  absWorkingDir: root, bundle: true, platform: "browser", format: "esm",
  // Include the separately bundled readers from build-document-assets.mjs.
  entryPoints: ["ui/index.tsx", "mammoth", "xlsx", "pdfjs-dist/legacy/build/pdf.mjs"],
  conditions: ["style"], write: false, outdir: "artifacts/notices", metafile: true, jsx: "automatic",
  loader: { ".woff2": "file", ".woff": "file", ".ttf": "file", ".otf": "file" },
  define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
});
const packages = new Map();
for (const path of Object.keys(result.metafile.inputs)) {
  let directory = dirname(resolve(root, path));
  while (relative(root, directory).split(sep).includes("node_modules")) {
    try {
      const pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
      if (!pkg.name || !pkg.version) { directory = dirname(directory); continue; }
      if (!packages.has(pkg.name)) {
        const files = (await readdir(directory)).filter((file) => /^(licen[cs]e|copying|notice)([.-].*)?$/i.test(file));
        const texts = [];
        for (const file of files) {
          try { texts.push(await readFile(join(directory, file), "utf8")); } catch {}
        }
        if (!texts.length) {
          const fallback = pkg.name.startsWith("@yomni/") ? join(root, "LICENSE")
            : join(root, "tools/licenses", `${pkg.name === "rehype-katex" ? "remark-math" : pkg.name}.LICENSE`);
          try { texts.push(await readFile(fallback, "utf8")); } catch {}
        }
        packages.set(pkg.name, { pkg, text: texts.join("\n\n") });
      }
      break;
    } catch { directory = dirname(directory); }
  }
}
const sections = ["Third-party software bundled in the Knowledge frontend.\nBlockNote is used unmodified under MPL-2.0. Its source is available at\nhttps://github.com/TypeCellOS/BlockNote/tree/v0.56.0\nNo BlockNote XL packages are included.\n"];
const missing = [];
for (const [name, { pkg, text }] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
  sections.push(`\n${"=".repeat(72)}\n${name} ${pkg.version}\nLicense: ${pkg.license ?? "See package source"}\n${typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url ?? pkg.homepage ?? ""}\n\n${text || "License text is available from the upstream source listed above."}`);
  if (!text) missing.push(name);
}
await writeFile(join(root, "THIRD_PARTY_NOTICES"), sections.join("\n").replace(/[ \t]+$/gm, ""));
console.log(`Generated notices for ${packages.size} bundled packages.${missing.length ? ` License identifiers only: ${missing.join(", ")}` : ""}`);
