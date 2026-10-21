import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import {
  lstat,
  readdir,
  realpath,
  symlink,
  unlink,
  mkdir,
  readFile,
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

/** Validate link ancestry without comparing every link against the entire tree. */
export function assertInstallationLayout(
  files: readonly InstallationFile[],
): void {
  const seen = new Set<string>();
  const links = new Set<string>();
  for (const file of files) {
    const key = file.path.toLowerCase();
    if (seen.has(key) || key === "receipt.json" || key === ".npmrc")
      throw new Error("Duplicate or reserved installation file");
    seen.add(key);
    if (file.target) links.add(key);
  }
  for (const file of files) {
    const path = file.path.toLowerCase();
    for (
      let offset = path.indexOf("/");
      offset !== -1;
      offset = path.indexOf("/", offset + 1)
    ) {
      if (links.has(path.slice(0, offset)))
        throw new Error("Installation link cannot contain archive entries");
    }
  }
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
  signal?: AbortSignal,
): Promise<InstallationFile[]> {
  const root = await realpath(directory);
  const files: InstallationFile[] = [];
  let bytes = 0,
    count = 0;
  const pending = [""];
  async function visit(path: string) {
    signal?.throwIfAborted();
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
        pending.push(path ? path + "/" + name : name);
        if (pending.length + count > 100_000)
          throw new Error("Plugin installation file limit exceeded");
      }
    } else if (info.isFile()) {
      bytes += info.size;
      if (info.size > 128 * 1024 * 1024 || bytes > 1024 * 1024 * 1024)
        throw new Error("Plugin installation size limit exceeded");
      const digest = createHash("sha256");
      let read = 0;
      if (info.size <= 256 * 1024) {
        const body = await readFile(target, { signal });
        read = body.length;
        digest.update(body);
      } else {
        for await (const chunk of createReadStream(target, { signal })) {
          signal?.throwIfAborted();
          read += chunk.length;
          if (read > info.size)
            throw new Error("Plugin installation changed during validation");
          digest.update(chunk);
        }
      }
      if (read !== info.size)
        throw new Error("Plugin installation changed during validation");
      files.push({
        path,
        sha256: digest.digest("hex"),
        executable: !!(info.mode & 0o111),
      });
    } else throw new Error("Unsupported plugin installation file");
  }
  await new Promise<void>((resolve, reject) => {
    let active = 0;
    let failed = false;
    let failure: unknown;
    const pump = () => {
      if (failed) pending.length = 0;
      while (!failed && active < 4 && pending.length) {
        const path = pending.pop()!;
        active++;
        void visit(path)
          .catch((error) => {
            if (!failed) failure = error;
            failed = true;
            pending.length = 0;
          })
          .finally(() => {
            active--;
            pump();
          });
      }
      if (!active && !pending.length) {
        if (failed) reject(failure);
        else resolve();
      }
    };
    pump();
  });
  return files.sort((a, b) => {
    const left = a.path.split("/"),
      right = b.path.split("/");
    for (let i = 0; i < Math.min(left.length, right.length); i++)
      if (left[i] !== right[i]) return left[i]! < right[i]! ? -1 : 1;
    return left.length - right.length;
  });
}
