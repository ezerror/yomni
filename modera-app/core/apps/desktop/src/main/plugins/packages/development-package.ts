import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { packageDigest } from "./installation-tree";
import { installationPath } from "./npm-tarball";
/** Pins a development deployment's resources; its explicitly linked dependency tree stays plugin-owned. */
export async function developmentPackageDigest(root: string) {
  const files: [string, string][] = [];
  let bytes = 0,
    count = 0;
  const visit = async (path: string) => {
    for (const name of (await readdir(join(root, path))).sort()) {
      if (!path && name === "node_modules") continue;
      const relative = path ? path + "/" + name : name;
      installationPath(relative);
      if (++count > 4096)
        throw new Error("Development deployment file limit exceeded");
      const file = join(root, relative),
        metadata = await lstat(file);
      if (metadata.isSymbolicLink())
        throw new Error("Development resource links are forbidden");
      if (metadata.isDirectory()) await visit(relative);
      else if (metadata.isFile()) {
        bytes += metadata.size;
        if (bytes > 128 * 1024 * 1024)
          throw new Error("Development deployment size limit exceeded");
        const content = await readFile(file);
        if (content.length !== metadata.size)
          throw new Error("Development resource changed");
        files.push([relative, packageDigest(content)]);
      } else throw new Error("Unsupported development resource");
    }
  };
  await visit("");
  return packageDigest(
    JSON.stringify(files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  );
}
