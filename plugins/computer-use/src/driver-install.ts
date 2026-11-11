import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import { unzipSync } from "fflate";

export const DRIVER_VERSION = "0.38.0";
export const RELEASE_URL = `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${DRIVER_VERSION}`;
const archives: Record<string, { file: string; sha256: string }> = {
  x64: { file: "cua-driver-rs-0.38.0-windows-x86_64-binary.zip", sha256: "5edaa74d0afa1b55a9668dbc4f32736507bd2bd4d75b18ca1dc8881bb12402b5" },
  arm64: { file: "cua-driver-rs-0.38.0-windows-arm64-binary.zip", sha256: "d25c8ebfffb34e4c095ea170baf47b87c35dc0d1116f42e46b39df2bcbff8700" },
};
const files = new Set(["cua-driver.exe", "cua-driver-uia.exe", "cua-cursor-theme.exe", "cua_driver_sdk.dll", "cua_driver_node_runtime.node", "cua_driver_abi.h"]);
export function managedDirectory(storage: string) {
  return join(storage, "drivers", `${DRIVER_VERSION}-${process.platform}-${process.arch}`);
}
export async function resolveDriver(storage: string, override: string): Promise<string | undefined> {
  if (override) {
    if (!isAbsolute(override) || !await isFile(override)) throw new Error("DRIVER_PATH_INVALID: select an absolute executable path in Computer Use settings.");
    return override;
  }
  const name = process.platform === "win32" ? "cua-driver.exe" : "cua-driver";
  const candidates = [join(managedDirectory(storage), name),
    ...(process.platform === "win32" ? [join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Programs", "Cua", "cua-driver", "bin", name)] : [join(homedir(), ".local", "bin", name), "/usr/local/bin/cua-driver", "/opt/homebrew/bin/cua-driver"]),
    ...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute).map((p) => join(p, name))];
  for (const candidate of candidates) if (await isFile(candidate)) return candidate;
  return undefined;
}
async function isFile(path: string) { try { return (await stat(path)).isFile(); } catch { return false; } }

/** Fixed release + pinned archive digest. Never executes remote installer scripts or alters PATH/autostart. */
export async function installDriver(storage: string, signal: AbortSignal) {
  if (process.platform !== "win32" || !archives[process.arch]) throw new Error("MANAGED_INSTALL_UNSUPPORTED: install Cua Driver using its official platform instructions, then select its executable.");
  const destination = managedDirectory(storage);
  const executable = join(destination, "cua-driver.exe");
  const archive = archives[process.arch]!;
  if (await isFile(executable)) return { path: executable, version: DRIVER_VERSION, installed: true };
  const parent = resolve(storage, "drivers");
  await mkdir(parent, { recursive: true });
  const lockPath = join(parent, "install.lock");
  const lock = await open(lockPath, "wx").catch(() => { throw new Error("INSTALL_BUSY: another installation is running. If Yomni previously crashed, remove drivers/install.lock from this plugin's storage and retry."); });
  const temporary = join(parent, `.install-${randomUUID()}`);
  try {
    signal.throwIfAborted();
    await mkdir(temporary);
    const response = await fetch(`${RELEASE_URL}/${archive.file}`, { signal });
    if (!response.ok || !response.body) throw new Error(`DRIVER_DOWNLOAD_FAILED: HTTP ${response.status}`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 80 * 1024 * 1024) throw new Error("DRIVER_ARCHIVE_TOO_LARGE");
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (createHash("sha256").update(bytes).digest("hex") !== archive.sha256) throw new Error("DRIVER_CHECKSUM_MISMATCH");
    const contents = unzipSync(bytes);
    for (const [name, data] of Object.entries(contents)) {
      // No traversal, nested directories, links or files outside the reviewed binary release.
      if (!files.has(name)) throw new Error(`UNEXPECTED_ARCHIVE_ENTRY: ${name}`);
      signal.throwIfAborted();
      await writeFile(join(temporary, name), data, { flag: "wx" });
    }
    for (const name of ["cua-driver.exe", "cua-driver-uia.exe"]) await access(join(temporary, name));
    await writeFile(join(temporary, "install.json"), JSON.stringify({ version: DRIVER_VERSION, archive: archive.file, sha256: archive.sha256 }));
    signal.throwIfAborted();
    await rename(temporary, destination);
    return { path: executable, version: DRIVER_VERSION, installed: true };
  } finally {
    // Both paths are constructed children of this plugin's storage, never supplied by tool input.
    await rm(temporary, { recursive: true, force: true });
    await lock.close();
    await rm(lockPath, { force: true });
  }
}
