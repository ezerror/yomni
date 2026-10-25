import { build } from "esbuild";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const packages = new Set();
for (const [entry, platform] of [["src/index.ts", "node"], ["ui/index.tsx", "browser"]]) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, metafile: true, platform, format: platform === "node" ? "cjs" : "esm", outdir: "artifacts/license-build", loader: { ".ttf": "file", ".woff2": "file" }, logLevel: "silent" });
  for (const output of Object.values(result.metafile.outputs)) {
    for (const [input, usage] of Object.entries(output.inputs)) {
      if (!input.includes("node_modules/") || !usage.bytesInOutput) continue;
      let directory = dirname(resolve(input));
      while (directory !== dirname(directory)) {
        try {
          const pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
          if (!pkg.name) { directory = dirname(directory); continue; }
          packages.add(directory); break;
        }
        catch { directory = dirname(directory); }
      }
    }
  }
}
const chunks = ["Third-party software bundled with pal.worktrees. System Git is required separately and is not redistributed.\n"];
const missing = [];
for (const directory of [...packages].sort()) {
  const pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
  let files = (await readdir(directory)).filter(name => /^(license|copying|notice)(\.|$)/i.test(name));
  if (!files.length) files = (await readdir(join(directory, "dist")).catch(() => [])).filter(name => /^(license|copying|notice)(\.|$)/i.test(name)).map(name => `dist/${name}`);
  chunks.push(`\n===== ${pkg.name}@${pkg.version} (${pkg.license ?? "see license"}) =====\n`);
  if (!files.length) {
    try { chunks.push(await readFile(pkg.name === "@anypal/ui" ? "LICENSE" : `vendor/${pkg.name.replaceAll("/", "-")}-LICENSE.txt`, "utf8")); }
    catch { missing.push({ name: pkg.name, repository: pkg.repository }); }
  }
  for (const file of files) chunks.push(await readFile(join(directory, file), "utf8"));
}
chunks.push("\n===== Geist font =====\n", await readFile("../../packages/ui/dist/fonts/Geist-LICENSE.txt", "utf8"));
chunks.push("\n===== Inter font =====\n", await readFile("vendor/Inter-LICENSE.txt", "utf8"));
if (missing.length) throw new Error(`Missing license text: ${JSON.stringify(missing)}`);
await writeFile("THIRD_PARTY_NOTICES", chunks.join("\n"));
console.log(`Collected ${packages.size} package licenses plus font licenses.`);
