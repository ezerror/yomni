import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

function missing(error: NodeJS.ErrnoException): undefined {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
  throw error;
}

async function readGitPointer(path: string) {
  const info = await lstat(path).catch(missing);
  if (!info?.isFile() || info.size > 16_384) return;
  return (await readFile(path, "utf8").catch(missing))?.trim();
}

/** Git linked worktrees point to an administration entry which in turn points back. */
async function isRegistered(marker: string) {
  const pointer = /^gitdir: ([^\r\n]+)$/.exec(
    (await readGitPointer(marker)) ?? "",
  );
  if (!pointer) return false;
  const gitDir = resolve(dirname(marker), pointer[1]!);
  const common = await readGitPointer(join(gitDir, "commondir"));
  const back = await readGitPointer(join(gitDir, "gitdir"));
  if (!common || !back) return false;
  const [registrationRoot, expectedRoot, checkout] = await Promise.all([
    realpath(dirname(gitDir)).catch(missing),
    realpath(join(resolve(gitDir, common), "worktrees")).catch(missing),
    realpath(resolve(gitDir, back)).catch(missing),
  ]);
  return (
    registrationRoot !== undefined &&
    expectedRoot !== undefined &&
    checkout !== undefined &&
    relative(registrationRoot, expectedRoot) === "" &&
    relative(marker, checkout) === ""
  );
}

export async function hasProfileWorktrees(source: string) {
  // Preserve the legacy guard. These directories predate durable registration.
  const legacy = join(source, "worktrees");
  const legacyInfo = await lstat(legacy).catch(missing);
  if (legacyInfo?.isDirectory() && (await readdir(legacy)).length) return true;

  const pending = [source];
  while (pending.length) {
    const directory = pending.pop()!;
    const entries = await readdir(directory, { withFileTypes: true }).catch(
      missing,
    );
    for (const entry of entries ?? []) {
      const file = join(directory, entry.name);
      if (entry.name === ".git") {
        if (entry.isFile() && (await isRegistered(file))) return true;
      } else if (entry.isDirectory()) {
        pending.push(file);
      }
    }
  }
  return false;
}
