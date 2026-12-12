import type { PluginCommandExecution } from "@yomni/plugin-sdk";
import type {
  ProcessSnapshot,
  ProcessReadResult,
} from "@yomni/plugin-sdk/desktop";
import { sanitizeCommandDiagnostic } from "@yomni/plugin-sdk/workspace-process";
import { gitPushDiagnostic, isNoUpstreamError } from "./git-remote-errors";

export type Commands = PluginCommandExecution["command"];
export class ActionError extends Error {}
export type GitRunner = (args: string[]) => Promise<string>;
export interface GitState {
  repository: boolean;
  branch: string;
  branches: string[];
  added: number;
  removed: number;
  files: number;
  untracked: number;
  staged: boolean;
  upstream: string;
}
export const emptyGit = (): GitState => ({
  repository: false,
  branch: "",
  branches: [],
  added: 0,
  removed: 0,
  files: 0,
  untracked: 0,
  staged: false,
  upstream: "",
});

export async function processOutput(
  commands: Commands,
  cwd: string,
  executable: string,
  args: string[],
  signal: AbortSignal,
  successCodes: readonly number[] = [0],
): Promise<string> {
  signal.throwIfAborted();
  const resource = (await commands.execute("yomni.process.start", {
    mode: "pipe",
    lifetime: "request",
    executable,
    args,
    cwd,
    timeoutMs: 45000,
    maxBufferChars: 2097152,
    env: {
      ...Object.fromEntries(
        Object.keys(process.env)
          .filter((key) => key.toUpperCase().startsWith("GIT_"))
          .map((key) => [key, null]),
      ),
      GIT_TERMINAL_PROMPT: "0",
    },
  })) as ProcessSnapshot;
  let cursor = 0,
    stdout = "",
    stderr = "";
  let stderrClipped = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = (await commands.execute("yomni.process.read", {
        processId: resource.processId,
        cursor,
        maxChars: 65536,
        waitMs: 1000,
      })) as ProcessReadResult;
      cursor = next.nextCursor;
      if (next.lostOutput)
        throw new ActionError("输出过多，请在终端中查看结果。");
      for (const chunk of next.chunks) {
        if (chunk.stream === "stdout") stdout += chunk.data;
        else {
          stderr += chunk.data;
          if (stderr.length > 8192) {
            stderrClipped = true;
            stderr = stderr.slice(-8192);
          }
        }
      }
      if (stdout.length > 2097152)
        throw new ActionError("输出过多，请在终端中查看结果。");
      if (next.status !== "exited" || next.hasMore) continue;
      if (!successCodes.includes(next.exit?.code ?? -1)) {
        const detail =
          executable === "git"
            ? sanitizeCommandDiagnostic(stderr, stderrClipped)
            : stderr;
        throw new Error(detail || `Process exited: ${next.exit?.code}`);
      }
      return stdout;
    }
  } finally {
    await commands
      .execute("yomni.process.release", { processId: resource.processId })
      .catch(() => undefined);
  }
}
export function gitRunner(
  commands: Commands,
  cwd: string,
  signal: AbortSignal,
): GitRunner {
  return async (args) => {
    try {
      return await processOutput(
        commands,
        cwd,
        "git",
        ["--no-pager", "--literal-pathspecs", ...args],
        signal,
      );
    } catch (error) {
      if (signal.aborted || error instanceof ActionError) throw error;
      const message =
        error instanceof Error ? error.message : "Git command failed.";
      const diagnostic =
        args[0] === "push"
          ? gitPushDiagnostic(message)
          : sanitizeCommandDiagnostic(message);
      throw new Error(diagnostic || "Git command failed.");
    }
  };
}
export function parseStatus(
  raw: string,
): Pick<GitState, "files" | "untracked" | "staged"> {
  const records = raw.split("\0");
  let files = 0,
    untracked = 0,
    staged = false;
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    files++;
    if (record.startsWith("??")) untracked++;
    else if (record[0] !== " " && record[0] !== "?") staged = true;
    if (/[RC]/.test(record.slice(0, 2))) i++;
  }
  return { files, untracked, staged };
}
export function parseNumstat(raw: string): { added: number; removed: number } {
  let added = 0,
    removed = 0;
  for (const line of raw.split("\n")) {
    const fields = line.split("\t");
    if (/^\d+$/.test(fields[0] ?? "")) added += Number(fields[0]);
    if (/^\d+$/.test(fields[1] ?? "")) removed += Number(fields[1]);
  }
  return { added, removed };
}
export async function readGit(git: GitRunner): Promise<GitState> {
  try {
    if ((await git(["rev-parse", "--show-prefix"])).trim()) return emptyGit();
  } catch (error) {
    if (error instanceof Error && /not a git repository/i.test(error.message))
      return emptyGit();
    throw error;
  }
  const branch = await git([
    "symbolic-ref",
    "--quiet",
    "--short",
    "HEAD",
  ]).catch(() => "");
  const branches = (
    await git(["for-each-ref", "--format=%(refname:short)", "refs/heads/"])
  )
    .trim()
    .split("\n")
    .filter(Boolean);
  const status = parseStatus(
    await git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
  );
  const hasHead = await git(["rev-parse", "--verify", "HEAD"]).then(
    () => true,
    () => false,
  );
  const diff = hasHead
    ? await git(["diff", "HEAD", "--numstat", "--no-renames"])
    : await git(["diff", "--cached", "--numstat", "--no-renames"]);
  const upstream = await git([
    "rev-parse",
    "--abbrev-ref",
    "--symbolic-full-name",
    "@{upstream}",
  ]).catch((error) => {
    if (isNoUpstreamError(error)) return "";
    throw error;
  });
  return {
    repository: true,
    branch: branch.trim(),
    branches,
    ...status,
    ...parseNumstat(diff),
    upstream: upstream.trim(),
  };
}
export async function switchBranch(git: GitRunner, branch: string) {
  const state = await readGit(git);
  if (!state.branches.includes(branch))
    throw new ActionError("分支已不存在，请刷新后重新选择。");
  if (state.files)
    throw new ActionError(
      "工作区有未提交改动，请先提交或在终端中贮藏改动后再切换。",
    );
  await git(["switch", "--", branch]);
}
export async function syncGit(git: GitRunner, operation: "push" | "pull") {
  if (!(await readGit(git)).upstream)
    throw new ActionError("请先在终端为当前分支设置远程上游。");
  await git(operation === "pull" ? ["pull", "--ff-only"] : ["push"]);
}
export async function commit(
  git: GitRunner,
  message: string,
  includeAll: boolean,
  push: boolean,
) {
  if (!message.trim()) throw new ActionError("请填写提交说明。");
  if (push) {
    const state = await readGit(git);
    if (!state.branch || !state.upstream)
      throw new ActionError(
        "请先在终端中设置当前分支的远程上游，再提交并推送。",
      );
  }
  if (includeAll) await git(["add", "--all"]);
  const staged = await git(["diff", "--cached", "--name-only", "-z"]);
  if (!staged)
    throw new ActionError("没有已暂存改动，请暂存文件或勾选包含全部改动。");
  await git(["commit", "-m", message.trim()]);
  if (push) {
    try {
      await git(["push"]);
    } catch (error) {
      console.warn("Project actions: push after commit failed", error);
      throw new ActionError(
        "本地提交已成功，推送未完成。请检查网络、远程权限或分支状态，然后单独点击推送。",
      );
    }
  }
}
