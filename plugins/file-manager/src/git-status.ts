import { fileCommand } from "./files";

export type GitEntry = {
  path: string;
  status:
    "added" | "deleted" | "modified" | "renamed" | "untracked" | "ignored";
  oldPath?: string;
  conflicted?: true;
  staged?: true;
  unstaged?: true;
};

const unmergedCodes = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

export function parseGitStatus(output: string, prefix: string): GitEntry[] {
  const records = output.split("\0"),
    entries: GitEntry[] = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (record.length < 4) continue;
    const code = record.slice(0, 2),
      path = record.slice(3);
    // In porcelain v1 -z the destination precedes the source, as a separate record.
    const previous = /[RC]/.test(code) ? records[++i] : undefined;
    if (!path.startsWith(prefix)) continue;
    const relative = path.slice(prefix.length);
    if (!relative) continue;
    const conflicted = unmergedCodes.has(code);
    const tracked = !conflicted && code !== "??" && code !== "!!";
    entries.push({
      path: relative,
      ...(previous?.startsWith(prefix) && previous.length > prefix.length
        ? { oldPath: previous.slice(prefix.length) }
        : {}),
      ...(conflicted ? { conflicted: true } : {}),
      ...(tracked && code[0] !== " " ? { staged: true } : {}),
      ...(tracked && code[1] !== " " ? { unstaged: true } : {}),
      status:
        code === "??"
          ? "untracked"
          : code === "!!"
            ? "ignored"
            : code.includes("D")
              ? "deleted"
              : code.includes("R")
                ? "renamed"
                : code.includes("A")
                  ? "added"
                  : "modified",
    });
  }
  return entries;
}
async function git(
  root: string,
  args: string[],
  signal: AbortSignal,
): Promise<string> {
  const resource = await fileCommand("yomni.process.start", {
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
    cwd: root,
    env: {
      ...Object.fromEntries(
        Object.keys(process.env)
          .filter((key) => key.toUpperCase().startsWith("GIT_"))
          .map((key) => [key, null]),
      ),
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
    },
    timeoutMs: 5000,
    maxBufferChars: 2 * 1024 * 1024,
  });
  let cursor = 0,
    output = "",
    error = "";
  try {
    for (;;) {
      signal.throwIfAborted();
      const result = await fileCommand("yomni.process.read", {
        processId: resource.processId,
        cursor,
        maxChars: 65536,
        waitMs: 1000,
      });
      cursor = result.nextCursor;
      if (result.lostOutput) throw Error("Git status output exceeded buffer");
      for (const chunk of result.chunks)
        if (chunk.stream === "stdout") output += chunk.data;
        else error += chunk.data;
      if (output.length + error.length > 2 * 1024 * 1024)
        throw Error("Git status output exceeded buffer");
      if (result.status !== "exited" || result.hasMore) continue;
      signal.throwIfAborted();
      if (result.exit?.code !== 0)
        throw Error(error || "Git status unavailable");
      return output;
    }
  } finally {
    await fileCommand("yomni.process.release", {
      processId: resource.processId,
    }).catch(() => {});
  }
}
export async function gitStatus(
  root: string,
  signal: AbortSignal,
): Promise<GitEntry[]> {
  const prefix = (
    await git(root, ["rev-parse", "--show-prefix"], signal)
  ).replace(/\r?\n$/, "");
  return parseGitStatus(
    await git(
      root,
      ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."],
      signal,
    ),
    prefix,
  );
}
