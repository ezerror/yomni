import { createHash } from "node:crypto";
import {
  lstat,
  readdir,
  readFile,
  realpath,
  symlink,
  unlink,
  mkdir,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";

export const packageDigest = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");
export interface InstallationFile {
  path: string;
  sha256?: string;
  target?: string;
  executable?: boolean;
}

/** Windows pnpm junctions contain absolute targets and must be rebuilt after a move. */
export async function removeInstallationLinks(
  root: string,
  files: readonly InstallationFile[],
): Promise<void> {
  for (const file of files)
    if (file.target) await unlink(join(root, file.path));
}
export async function restoreInstallationLinks(
  root: string,
  files: readonly InstallationFile[],
): Promise<void> {
  for (const file of files)
    if (file.target) {
      const target = join(root, file.target);
      const kind = (await lstat(target)).isDirectory() ? "junction" : "file";
      await mkdir(dirname(join(root, file.path)), { recursive: true });
      await symlink(
        process.platform === "win32"
          ? target
          : relative(join(root, file.path, ".."), target),
        join(root, file.path),
        kind,
      );
    }
}

/** Includes content and internal link destinations, never traverses dependency cycles. */
export async function installationTree(
  directory: string,
): Promise<InstallationFile[]> {
  const root = await realpath(directory);
  const files: InstallationFile[] = [];
  let bytes = 0,
    count = 0;
  async function visit(path: string) {
    if (++count > 100_000)
      throw new Error("Plugin installation file limit exceeded");
    const target = join(root, path);
    const info = await lstat(target);
    if (info.isSymbolicLink()) {
      const resolved = await realpath(target);
      const destination = relative(root, resolved).replaceAll("\\", "/");
      if (
        !destination ||
        destination.startsWith("../") ||
        destination === ".." ||
        isAbsolute(destination)
      )
        throw new Error("Plugin dependency link escapes installation");
      files.push({ path, target: destination });
    } else if (info.isDirectory()) {
      for (const name of (await readdir(target)).sort()) {
        if (!path && ["receipt.json", ".npmrc"].includes(name)) continue;
        await visit(path ? path + "/" + name : name);
      }
    } else if (info.isFile()) {
      bytes += info.size;
      if (info.size > 128 * 1024 * 1024 || bytes > 1024 * 1024 * 1024)
        throw new Error("Plugin installation size limit exceeded");
      const content = await readFile(target);
      if (content.length !== info.size)
        throw new Error("Plugin installation changed during validation");
      files.push({
        path,
        sha256: packageDigest(content),
        executable: !!(info.mode & 0o111),
      });
    } else throw new Error("Unsupported plugin installation file");
  }
  await visit("");
  return files;
}
