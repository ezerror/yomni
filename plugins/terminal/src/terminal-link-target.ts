import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

export async function resolveTerminalFile(
  path: string,
  startupDirectory: string,
  workingDirectory?: string,
) {
  if (!path || /[\0\r\n]/.test(path)) return;
  const base = workingDirectory && isAbsolute(workingDirectory)
    ? workingDirectory
    : startupDirectory;
  const homeRelative = /^(?:\.[\\/])?~[\\/](.*)$/.exec(path);
  const candidate = homeRelative
    ? resolve(homedir(), homeRelative[1]!)
    : resolve(base, path);
  try {
    const canonical = await realpath(candidate);
    const details = await stat(canonical);
    if (details.isDirectory()) return { path: canonical, kind: "directory" as const };
    if (details.isFile()) return { path: canonical, kind: "file" as const };
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? ""))
      throw error;
  }
}
