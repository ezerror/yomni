import { lstat, readdir, readlink, realpath } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function comparable(path) {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function contains(root, path) {
  const offset = relative(comparable(root), comparable(path));
  return (
    offset === "" ||
    (!isAbsolute(offset) && offset !== ".." && !offset.startsWith(`..${sep}`))
  );
}

export function listWorktrees(repository) {
  const result = spawnSync(
    "git",
    [
      "--no-optional-locks",
      "-C",
      repository,
      "worktree",
      "list",
      "--porcelain",
      "-z",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(result.stderr.trim() || "Cannot list worktrees.");
  return result.stdout
    .split("\0")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice(9));
}

// Read-only: never follows a directory symlink or junction while traversing.
export async function inspectWorktree(path) {
  const root = resolve(path);
  const report = {
    root,
    safe: false,
    directories: 0,
    internalLinks: 0,
    links: [],
    errors: [],
  };
  try {
    const info = await lstat(root);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(
        "Worktree root must be a real directory, not a link or file.",
      );
    }
    if (comparable(await realpath(root)) !== comparable(root)) {
      throw new Error("Worktree root contains a linked parent directory.");
    }
  } catch (error) {
    report.errors.push({ path: root, message: error.message });
    return report;
  }

  const pending = [root];
  const inspectDirectory = async (directory) => {
    try {
      // Recheck before opening: a directory may have changed since enumeration.
      const info = await lstat(directory);
      if (
        info.isSymbolicLink() ||
        !info.isDirectory() ||
        !contains(root, await realpath(directory))
      ) {
        throw new Error(
          "Directory changed or resolves outside the worktree; rescan while it is idle.",
        );
      }
      const entries = await readdir(directory, { withFileTypes: true });
      report.directories += 1;
      for (const entryInfo of entries) {
        const name = entryInfo.name;
        if (name === ".git" && !entryInfo.isSymbolicLink()) continue;
        if (!entryInfo.isSymbolicLink() && !entryInfo.isDirectory()) continue;
        const entry = join(directory, name);
        try {
          if (entryInfo.isSymbolicLink()) {
            if (!(await lstat(entry)).isSymbolicLink())
              throw new Error("Link changed during scan; rescan while idle.");
            const target = await readlink(entry);
            try {
              const resolvedTarget = await realpath(entry);
              if (contains(root, resolvedTarget)) report.internalLinks += 1;
              else
                report.links.push({
                  path: entry,
                  target,
                  resolvedTarget,
                  reason: "external",
                });
            } catch (error) {
              report.links.push({
                path: entry,
                target,
                reason: "unresolved",
                message: error.message,
              });
            }
          } else if (entryInfo.isDirectory()) pending.push(entry);
        } catch (error) {
          report.errors.push({ path: entry, message: error.message });
        }
      }
    } catch (error) {
      report.errors.push({ path: directory, message: error.message });
    }
  };
  while (pending.length)
    await Promise.all(pending.splice(-16).map(inspectDirectory));
  report.links.sort((left, right) => left.path.localeCompare(right.path));
  report.errors.sort((left, right) => left.path.localeCompare(right.path));
  report.safe = report.links.length === 0 && report.errors.length === 0;
  return report;
}

export async function main(args) {
  let all = false;
  let json = false;
  let path;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--all") all = true;
    else if (argument === "--json") json = true;
    else if (
      argument === "--path" &&
      args[index + 1] &&
      !args[index + 1].startsWith("--")
    ) {
      if (path !== undefined) throw new Error("Specify --path only once.");
      path = args[++index];
    } else if (argument === "--help") {
      console.log(
        "Usage: node tools/check-worktree-cleanup.mjs (--all | --path <directory>) [--json]\nRead-only. Exit 0: no external links; 1: unsafe links; 2: incomplete scan or invalid input.\nStop writers before scanning. Never use a successful scan as permission to delete source changes.",
      );
      return 0;
    } else throw new Error(`Unknown or incomplete argument: ${argument}`);
  }
  if (all === (path !== undefined))
    throw new Error("Choose exactly one of --all or --path <directory>.");
  const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const worktrees = listWorktrees(repository);
  const primary = worktrees[0];
  const paths = all ? worktrees.slice(1) : [resolve(path)];
  if (
    paths.some(
      (entry) =>
        contains(entry, primary) ||
        (contains(primary, entry) &&
          !worktrees
            .slice(1)
            .some((worktree) => comparable(worktree) === comparable(entry))),
    )
  ) {
    throw new Error(
      "Refusing cleanup checks for the primary checkout. Choose a secondary worktree.",
    );
  }
  const reports = [];
  for (const entry of paths) reports.push(await inspectWorktree(entry));
  if (json) console.log(JSON.stringify(reports, null, 2));
  else {
    for (const report of reports) {
      console.log(
        `${report.safe ? "PASS" : "BLOCKED"} ${report.root}: ${report.links.length} unsafe links, ${report.errors.length} scan errors`,
      );
      for (const link of report.links)
        console.log(
          `  ${link.reason}: ${link.path} -> ${link.resolvedTarget ?? link.target}`,
        );
      for (const error of report.errors)
        console.error(`  error: ${error.path}: ${error.message}`);
    }
    console.log(
      "Read-only check. Resolve every BLOCKED result and rerun immediately before cleanup; do not recursively delete through links.",
    );
  }
  return reports.some((report) => report.errors.length)
    ? 2
    : reports.some((report) => !report.safe)
      ? 1
      : 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
