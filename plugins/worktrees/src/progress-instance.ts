import { randomUUID } from "node:crypto";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gitPathLine, resolveGitMetadataPath, sameWorktreePath } from "./git-paths";

async function readRegistrationFile(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > 16_384) return undefined;
  const value = gitPathLine(await readFile(path, "utf8"));
  return value && !value.includes("\0") ? value : undefined;
}

async function markerPath(common: string, worktree: string) {
  if (!(await lstat(worktree)).isDirectory()) return undefined;
  const gitFile = join(worktree, ".git");
  const pointer = await readRegistrationFile(gitFile);
  const prefix = "gitdir: ";
  if (!pointer?.startsWith(prefix)) return undefined;
  const directory = resolveGitMetadataPath(worktree, pointer.slice(prefix.length));
  const worktrees = join(common, "worktrees");
  if (!sameWorktreePath(worktrees, dirname(directory))) return undefined;
  if (
    !(await lstat(worktrees)).isDirectory() ||
    !(await lstat(directory)).isDirectory()
  )
    return undefined;

  const [back, shared] = await Promise.all([
    readRegistrationFile(join(directory, "gitdir")),
    readRegistrationFile(join(directory, "commondir")),
  ]);
  if (
    !back ||
    !shared ||
    !sameWorktreePath(gitFile, resolveGitMetadataPath(directory, back)) ||
    !sameWorktreePath(common, resolveGitMetadataPath(directory, shared))
  )
    return undefined;
  return join(directory, "yomni-progress-instance");
}

/** Only called after this manager creates a new linked worktree. */
export async function registerProgressInstance(common: string, worktree: string) {
  const marker = await markerPath(common, worktree);
  if (!marker) throw new Error("Could not verify the new Git worktree registration");
  const instance = randomUUID();
  await writeFile(marker, `${instance}\n`, { flag: "wx" });
  return instance;
}

export async function matchesProgressInstance(
  common: string,
  worktree: string,
  instance: string | undefined,
): Promise<boolean> {
  if (!instance) return false;
  try {
    const marker = await markerPath(common, worktree);
    return marker !== undefined && (await readRegistrationFile(marker)) === instance;
  } catch {
    // A missing or unreadable registration cannot supply old progress.
    return false;
  }
}
