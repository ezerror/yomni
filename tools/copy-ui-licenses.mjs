import { cp, mkdir, readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
await cp("node_modules/@pal/ui/dist/third-party", "dist/third-party", {
  recursive: true,
});
await mkdir("dist/third-party/pierre-diffs", { recursive: true });
await cp(
  "node_modules/@pierre/diffs/LICENSE.md",
  "dist/third-party/pierre-diffs/LICENSE.txt",
);
await mkdir("dist/third-party/pierre-theme", { recursive: true });
await cp(
  "node_modules/@pierre/theme/LICENSE",
  "dist/third-party/pierre-theme/LICENSE.txt",
);
await cp(
  "node_modules/@pierre/theme/NOTICE.md",
  "dist/third-party/pierre-theme/NOTICE.txt",
);
await mkdir("dist/third-party/pierre-theming", { recursive: true });
await cp(
  "node_modules/@pierre/theming/LICENSE.md",
  "dist/third-party/pierre-theming/LICENSE.txt",
);
await mkdir("dist/third-party/shiki", { recursive: true });
await cp("node_modules/shiki/LICENSE", "dist/third-party/shiki/LICENSE.txt");
const copied = new Set();
async function copyDocumentLicenses(dependency, parent = import.meta.url) {
  const require = createRequire(parent);
  let packagePath;
  try {
    packagePath = require.resolve(`${dependency}/package.json`);
  } catch (error) {
    if (error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
    let directory = dirname(require.resolve(dependency));
    while (!packagePath) {
      const candidate = join(directory, "package.json");
      try {
        if (JSON.parse(await readFile(candidate, "utf8")).name === dependency)
          packagePath = candidate;
      } catch {}
      const next = dirname(directory);
      if (next === directory)
        throw new Error(`Cannot locate license metadata for ${dependency}`);
      directory = next;
    }
  }
  if (copied.has(packagePath)) return;
  copied.add(packagePath);
  const directory = dirname(packagePath);
  const manifest = JSON.parse(await readFile(packagePath, "utf8"));
  const output = join("dist/third-party", manifest.name);
  const files = await readdir(directory);
  let licenses = files.filter((file) =>
    /^(license|copying|notice)(\.|$)/i.test(file),
  );
  // Some older transitive packages carry their license in the package README.
  if (!licenses.length)
    licenses = files.filter((file) => /^readme(\.|$)/i.test(file));
  await mkdir(output, { recursive: true });
  for (const file of licenses)
    await cp(join(directory, file), join(output, `${file}.txt`));
  for (const child of Object.keys(manifest.dependencies ?? {})) {
    await copyDocumentLicenses(child, packagePath);
  }
}
for (const dependency of ["pdfjs-dist", "mammoth", "xlsx", "fflate"]) {
  await copyDocumentLicenses(dependency);
}
