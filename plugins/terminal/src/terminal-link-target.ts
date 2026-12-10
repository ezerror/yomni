import { realpath, stat } from "@yomni/plugin-sdk/workspace-fs";
import { isRemotePath, remotePath, resolve as resolveWorkspace, workspaceUri } from "@yomni/plugin-sdk/workspace-path";
import { homedir } from "node:os";
import { isAbsolute, posix, resolve } from "node:path";
import { windowsPathForWslLink, type WslTerminalLocation } from "./wsl-terminal-path";

export async function resolveTerminalFile(
  path: string,
  startupDirectory: string,
  {
    workingDirectory,
    wslLocation,
    signal,
  }: { workingDirectory?: string; wslLocation?: WslTerminalLocation; signal: AbortSignal },
) {
  if (!path || /[\0\r\n]/.test(path)) return;
  const homeRelative = /^(?:\.[\\/])?~[\\/](.*)$/.exec(path);
  try {
    let candidate: string;
    if (isRemotePath(startupDirectory)) {
      if (path.includes("\\") || /^[a-z][\w+.-]*:/i.test(path)) return;
      const { profileId } = remotePath(startupDirectory);
      // An OSC file URL may carry the shell hostname. The PTY's connection
      // determines where the path is resolved, including home-relative paths.
      const remoteFile = path.replace(/^\/\/[^/]+(?=\/)/, "");
      const base = homeRelative
        ? await realpath(workspaceUri(profileId, "/~"))
        : workingDirectory && posix.isAbsolute(workingDirectory)
          ? workspaceUri(profileId, workingDirectory)
          : startupDirectory;
      candidate = resolveWorkspace(base, homeRelative?.[1] ?? remoteFile);
    } else if (wslLocation) {
      const translated = await windowsPathForWslLink(path, workingDirectory, wslLocation, signal);
      if (!translated) return;
      candidate = translated;
    } else {
      const base = workingDirectory && isAbsolute(workingDirectory) ? workingDirectory : startupDirectory;
      candidate = homeRelative ? resolve(homedir(), homeRelative[1]!) : resolve(base, path);
    }
    const canonical = await realpath(candidate);
    const details = await stat(canonical);
    if (details.isDirectory()) return { path: canonical, kind: "directory" as const };
    if (details.isFile()) return { path: canonical, kind: "file" as const };
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? ""))
      throw error;
  }
}
