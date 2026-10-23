import {
  lstat,
  mkdir,
  readdir,
  realpath,
  symlink,
  unlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
export interface InstallationLink {
  path: string;
  target: string;
}

/** Validate link ancestry without comparing every link against the entire tree. */
export function assertLinkLayout(files: readonly InstallationLink[]): void {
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
  files: readonly InstallationLink[],
): Promise<void> {
  for (const file of files)
    if (file.target) await unlink(join(root, file.path));
}
export async function restoreInstallationLinks(
  root: string,
  files: readonly InstallationLink[],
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

/** Packaging/preparation inventory only; never reads file contents or follows dependency links. */
export async function scanInstallationLayout(
  directory: string,
  signal?: AbortSignal,
): Promise<{ files: string[]; links: InstallationLink[] }> {
  const root = await realpath(directory);
  const files: string[] = [];
  const links: InstallationLink[] = [];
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
      links.push({ path, target: destination });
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
      files.push(path);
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
  return {
    files: files.sort(),
    links: links.sort((a, b) => a.path.localeCompare(b.path)),
  };
}
