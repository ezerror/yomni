import {
  relativeWorktreePath,
  sameWorktreePath,
} from "../../../../../plugins/worktrees/src/git-paths";

const wslUnc = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]/i;
const sharedMount = /^\/mnt\/[a-z](?:\/|$)/i;
const windows = { platform: "win32" } as const;

export function isWslUncPathForCallerLinuxPath(
  unc: string,
  linux: string,
  distro: string,
): boolean {
  return (
    wslUnc.test(unc) &&
    sameWorktreePath(unc, linux, { ...windows, wslDistro: distro })
  );
}

export function isWslUncPathForLinuxMountedPath(
  unc: string,
  linux: string,
): boolean {
  return (
    wslUnc.test(unc) &&
    sharedMount.test(linux) &&
    sameWorktreePath(unc, linux, windows)
  );
}

export function normalizeRuntimePathForComparison(path: string): string {
  const relative = relativeWorktreePath("/", path, { platform: "linux" });
  if (relative === null) throw new Error("Expected a POSIX path");
  return "/" + relative;
}

export function relativePathInsideRoot(
  root: string,
  path: string,
): string | null {
  return relativeWorktreePath(root, path);
}

export function isPathInsideOrEqual(root: string, path: string): boolean {
  return relativeWorktreePath(root, path) !== null;
}
