import { access, lstat, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { t, x } from "tar";
import { packageDigest } from "./installation-tree";
import { inspectPluginPackage } from "./inspect-package";

export function installationPath(path: string): string {
  if (
    !path ||
    path.length > 600 ||
    path.includes("\\") ||
    path.startsWith("/") ||
    /[:\x00-\x1f]/.test(path) ||
    path
      .split("/")
      .some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          part.endsWith(".") ||
          part.endsWith(" ") ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
  )
    throw new Error("Unsafe plugin archive path");
  return path;
}

/** Extract only bounded regular entries, with a complete validation pass first. */
export async function extractRegularArchive(
  file: string,
  directory: string,
  prefix = "",
): Promise<void> {
  let bytes = 0,
    count = 0;
  let failure: Error | undefined;
  const seen = new Set<string>();
  await t({
    file,
    strict: true,
    onReadEntry(entry) {
      try {
        if (++count > 100_000)
          throw new Error("Plugin archive entry limit exceeded");
        const path = entry.path.replace(/\/$/, "");
        installationPath(path);
        if (prefix && path !== prefix && !path.startsWith(prefix + "/"))
          throw new Error("Unexpected npm archive root");
        if (!["File", "Directory"].includes(entry.type))
          throw new Error(
            "Plugin archive links and special entries are forbidden",
          );
        const key = path.toLowerCase();
        if (seen.has(key)) throw new Error("Duplicate plugin archive entry");
        seen.add(key);
        bytes += entry.size;
        if (entry.size > 128 * 1024 * 1024 || bytes > 1024 * 1024 * 1024)
          throw new Error("Plugin archive size limit exceeded");
      } catch (error) {
        failure ??= error as Error;
      }
    },
  });
  if (failure) throw failure;
  await mkdir(directory);
  // The archive has already passed the bounded, regular-entry-only scan.
  // Windows libarchive avoids thousands of per-entry JS filesystem callbacks.
  // Use the OS binary by absolute path, never a plugin/PATH supplied command.
  if (process.platform === "win32") {
    const executable = join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "tar.exe",
    );
    const available = await access(executable).then(
      () => true,
      (error) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
    if (available) {
      await promisify(execFile)(
        executable,
        [
          "-xmf",
          file,
          "-C",
          directory,
          "--no-same-owner",
          "--no-same-permissions",
          ...(prefix ? ["--strip-components", "1"] : []),
        ],
        { windowsHide: true, timeout: 180_000, maxBuffer: 64 * 1024 },
      );
      return;
    }
  }
  await x({
    file,
    cwd: directory,
    strip: prefix ? 1 : 0,
    strict: true,
    preservePaths: false,
    // Timestamps are not installation identity. Avoid an extra metadata write
    // per dependency file; preserve executable modes where the OS uses them.
    noMtime: true,
    noChmod: process.platform === "win32",
  });
}

export async function inspectNpmTarball(
  file: string,
  sha256: string,
  directory: string,
) {
  if ((await lstat(file)).size > 128 * 1024 * 1024)
    throw new Error("Npm plugin tarball size limit exceeded");
  if (
    !/^[a-f0-9]{64}$/.test(sha256) ||
    packageDigest(await readFile(file)) !== sha256
  )
    throw new Error("Npm plugin tarball integrity mismatch");
  await extractRegularArchive(file, directory, "package");
  return inspectPluginPackage(directory);
}
