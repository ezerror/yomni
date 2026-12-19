import { fileURLToPath } from "node:url";
import { cp, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
await cp(join(dirname(fileURLToPath(import.meta.resolve("@yomni/ui"))), "third-party"), "dist/third-party", {
  recursive: true,
});
await mkdir("dist/third-party/pierre-diffs", { recursive: true });
await cp(
  join(await dependencyDirectory("@pierre/diffs"), "LICENSE.md"),
  "dist/third-party/pierre-diffs/LICENSE.txt",
);
await mkdir("dist/third-party/pierre-theme", { recursive: true });
await cp(
  join(await dependencyDirectory("@pierre/theme"), "LICENSE"),
  "dist/third-party/pierre-theme/LICENSE.txt",
);
await cp(
  join(await dependencyDirectory("@pierre/theme"), "NOTICE.md"),
  "dist/third-party/pierre-theme/NOTICE.txt",
);
await mkdir("dist/third-party/pierre-theming", { recursive: true });
await cp(
  join(await dependencyDirectory("@pierre/theming"), "LICENSE.md"),
  "dist/third-party/pierre-theming/LICENSE.txt",
);
await mkdir("dist/third-party/shiki", { recursive: true });
await cp(join(await dependencyDirectory("shiki"), "LICENSE"), "dist/third-party/shiki/LICENSE.txt");

await cp(
  join(await dependencyDirectory("@shikijs/langs-precompiled"), "LICENSE"),
  "dist/third-party/shiki/langs-precompiled-LICENSE.txt",
);

async function dependencyDirectory(name) {
  let directory = dirname(fileURLToPath(import.meta.resolve(name)));
  while (true) {
    try {
      const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
      if (manifest.name === name) return directory;
    } catch {}
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`Cannot locate license files for ${name}`);
    directory = parent;
  }
}
