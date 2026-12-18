import {
  isAbsolute,
  relative,
  resolve,
} from "@yomni/plugin-sdk/workspace-path";
import { realpath, execute } from "./adapters/host";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import type {
  ProcessSnapshot,
  ProcessReadResult,
} from "@yomni/plugin-sdk/desktop";

async function runGit(
  cwd: string,
  args: string[],
  signal: AbortSignal,
  binary: boolean,
): Promise<Buffer> {
  signal.throwIfAborted();
  const resource = (await execute("yomni.process.start", {
    mode: "pipe",
    lifetime: "request",
    executable: "git",
    args: [
      "--no-pager",
      "--literal-pathspecs",
      "-c",
      "core.hooksPath=",
      ...args,
    ],
    cwd,
    timeoutMs: 30000,
    maxBufferChars: 24 * 1024 * 1024,
    stdoutEncoding: "base64",
    env: {
      ...Object.fromEntries(
        Object.keys(process.env)
          .filter((k) => k.toUpperCase().startsWith("GIT_"))
          .map((k) => [k, null]),
      ),
      GIT_TERMINAL_PROMPT: "0",
      GIT_OPTIONAL_LOCKS: "0",
    },
  })) as ProcessSnapshot;
  const chunks: Buffer[] = [];
  let cursor = 0,
    bytes = 0,
    stderr = "",
    encoded = "";
  const limit = binary ? 16 * 1024 * 1024 : 2 * 1024 * 1024;
  try {
    for (;;) {
      signal.throwIfAborted();
      const result = (await execute("yomni.process.read", {
        processId: resource.processId,
        cursor,
        maxChars: 65536,
        waitMs: 1000,
      })) as ProcessReadResult;
      cursor = result.nextCursor;
      if (result.lostOutput) throw new Error("Git output exceeded host buffer");
      for (const chunk of result.chunks) {
        if (chunk.stream === "stdout") {
          encoded += chunk.data;
          const frames = encoded.split("\n");
          encoded = frames.pop()!;
          for (const frame of frames) {
            const value = Buffer.from(frame, "base64");
            chunks.push(value);
            bytes += value.length;
          }
        } else stderr = (stderr + chunk.data).slice(-8192);
      }
      if (bytes > limit) throw new Error("Git output exceeds review limit");
      if (result.status !== "exited" || result.hasMore) continue;
      signal.throwIfAborted();
      if (result.exit?.code !== 0)
        throw new Error(
          stderr.trim() ||
            `Git failed (${result.exit?.reason ?? result.exit?.code})`,
        );
      if (encoded) throw new Error("Incomplete binary output frame");
      return Buffer.concat(chunks);
    }
  } finally {
    await execute("yomni.process.release", {
      processId: resource.processId,
    }).catch(() => {});
  }
}
export async function git(
  cwd: string,
  args: string[],
  signal: AbortSignal,
): Promise<string> {
  return (await runGit(cwd, args, signal, false)).toString("utf8");
}
export function gitBytes(
  cwd: string,
  args: string[],
  signal: AbortSignal,
): Promise<Buffer> {
  return runGit(cwd, args, signal, true);
}

export async function repository(
  context: Pick<ToolContext, "workspacePath" | "signal">,
): Promise<string> {
  return (await inspectRepository(context, false)).root;
}

export async function inspectRepository(
  context: Pick<ToolContext, "workspacePath" | "signal">,
  readHead = true,
) {
  if (!context.workspacePath)
    throw new Error("A project workspace is required");
  const workspace = await realpath(context.workspacePath);
  // Git omits unresolved revisions with --revs-only (e.g. an unborn HEAD).
  const output = (await git(workspace, [
    "rev-parse", "--show-toplevel", ...(readHead ? ["--revs-only", "HEAD"] : []),
  ], context.signal)).trimEnd();
  const match = readHead ? /\r?\n([0-9a-f]{40}|[0-9a-f]{64})$/.exec(output) : null;
  const root = await realpath(resolve(workspace, match ? output.slice(0, match.index) : output));
  if (relative(workspace, root) !== "")
    throw new Error("Open the repository root as the project workspace");
  return { root, head: match?.[1] };
}

export function selectedPaths(paths: unknown, required = false): string[] {
  if (paths === undefined && !required) return [];
  if (!Array.isArray(paths) || !paths.length || paths.length > 100)
    throw new Error("Select 1–100 explicit paths");
  return paths.map((path) => {
    if (
      typeof path !== "string" ||
      !path ||
      path.length > 2000 ||
      isAbsolute(path) ||
      /^[A-Za-z]:/.test(path) ||
      path.includes("\0") ||
      path
        .split(/[\\/]/)
        .some((part) => part === ".." || part.toLowerCase() === ".git")
    )
      throw new Error("Invalid repository-relative path");
    return path;
  });
}
