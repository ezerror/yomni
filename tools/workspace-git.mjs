import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);

async function git(directory, args) {
  const { stdout } = await exec("git", ["-C", directory, ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    timeout: 120_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout.trim();
}

export async function discoverRepositories(workspace) {
  const candidates = [
    join(workspace, "modera"),
    join(workspace, "modera-docs"),
  ];
  const plugins = join(workspace, "plugins");
  if (existsSync(plugins)) {
    for (const entry of await readdir(plugins, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        /^(?:plugin|pal)-/.test(entry.name) &&
        existsSync(join(plugins, entry.name, "plugin.json"))
      ) {
        candidates.push(join(plugins, entry.name));
      }
    }
  }
  return candidates
    .filter((directory) => existsSync(join(directory, ".git")))
    .sort();
}

export async function inspectRepository(directory, { fetch = false } = {}) {
  const branch = await git(directory, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "HEAD",
  ]).catch(() => "");
  const changes = await git(directory, [
    "status",
    "--porcelain=v1",
    "--untracked-files=all",
  ]);
  const head = await git(directory, ["rev-parse", "--verify", "HEAD"]).catch(
    () => "",
  );
  const result = { directory, branch, changes, head, ahead: 0, behind: 0 };
  if (!head || !branch) return result;
  const tracking = await git(directory, [
    "for-each-ref",
    "--format=%(upstream:remotename)|%(upstream:remoteref)|%(upstream)",
    `refs/heads/${branch}`,
  ]);
  const [remote, remoteRef, upstream] = tracking.split("|");
  Object.assign(result, { remote, remoteRef, upstream });
  if (!remote || !remoteRef || !upstream || remote === ".") return result;
  if (fetch) await git(directory, ["fetch", "--prune", remote]);
  const counts = await git(directory, [
    "rev-list",
    "--left-right",
    "--count",
    `HEAD...${upstream}`,
  ]);
  const [ahead, behind] = counts.split(/\s+/).map(Number);
  return { ...result, ahead, behind };
}

export async function pushRepository(directory) {
  const state = await inspectRepository(directory, { fetch: true });
  if (!state.head && !state.changes)
    return { ...state, outcome: "skipped (empty repository)" };
  if (state.changes)
    throw new Error(
      "Uncommitted changes; commit them with release notes before pushing",
    );
  if (!state.branch)
    throw new Error("Detached HEAD; select a branch before pushing");
  if (!state.remote || !state.remoteRef || state.remote === ".")
    throw new Error("No remote upstream configured");
  if (state.behind)
    throw new Error(
      `Remote is ahead by ${state.behind} commit(s); reconcile before pushing`,
    );
  if (!state.ahead) return { ...state, outcome: "up to date" };
  // Explicit refspec keeps push.default from pushing unrelated branches.
  await git(directory, ["push", state.remote, `HEAD:${state.remoteRef}`]);
  const remoteHead = await git(directory, [
    "ls-remote",
    "--exit-code",
    state.remote,
    state.remoteRef,
  ]);
  if (remoteHead.split(/\s+/)[0] !== state.head)
    throw new Error("Remote HEAD verification failed after push");
  return { ...state, outcome: `pushed ${state.ahead} commit(s)` };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => !["--push", "--fetch", "--help"].includes(arg))) {
    throw new Error(
      "Usage: npm run git:status -- [--fetch] | npm run git:push",
    );
  }
  if (args.includes("--help")) {
    console.log(
      "Inspect modera, modera-docs and plugins/plugin-*; --fetch refreshes tracking refs; --push pushes clean current branches to their configured upstreams.",
    );
    return;
  }
  const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const repositories = await discoverRepositories(workspace);
  const results = [];
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, repositories.length) }, async () => {
      while (cursor < repositories.length) {
        const directory = repositories[cursor++];
        const name = directory
          .slice(workspace.length + 1)
          .replaceAll("\\", "/");
        try {
          const state = args.includes("--push")
            ? await pushRepository(directory)
            : await inspectRepository(directory, {
                fetch: args.includes("--fetch"),
              });
          const row = {
            repository: name,
            branch: state.branch || "detached",
            changes: state.changes ? state.changes.split("\n").length : 0,
            ahead: state.ahead,
            behind: state.behind,
            result:
              state.outcome ||
              (!state.head
                ? "empty"
                : state.upstream
                  ? "checked"
                  : "no upstream"),
          };
          results.push(row);
          console.log(
            `${name}: ${row.result}; changes=${row.changes}, ahead=${row.ahead}, behind=${row.behind}`,
          );
        } catch (error) {
          results.push({ repository: name, result: "FAILED" });
          console.error(`${name}: ${error.stderr?.trim() || error.message}`);
          process.exitCode = 1;
        }
      }
    }),
  );
  console.table(
    results.sort((a, b) => a.repository.localeCompare(b.repository)),
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
