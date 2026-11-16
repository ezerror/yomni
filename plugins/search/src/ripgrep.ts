import {
  isRemotePath,
  remotePath,
  workspaceUri,
} from "@yomni/plugin-sdk/workspace-path";
import { relative, isAbsolute } from "@yomni/plugin-sdk/workspace-path";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import type { PluginCommandExecution } from "@yomni/plugin-sdk";
import type {
  ProcessSnapshot,
  ProcessReadResult,
} from "@yomni/plugin-sdk/desktop";
import { readTarget } from "./adapters/target";

export interface SearchInput {
  path?: string;
  glob?: string;
  offset?: number;
  limit?: number;
  pattern?: string;
  regex?: boolean;
  caseSensitive?: boolean;
}
const excluded = [
  "node_modules",
  ".git",
  "target",
  "dist",
  "out",
  "build",
  ".next",
  ".cache",
  ".venv",
  "venv",
  "coverage",
];
export type Match = {
  path: string;
  line: number;
  text: string;
  lineTruncated: boolean;
};
export interface SearchResult {
  files?: string[];
  matches?: Match[];
  backend: string;
  truncated: boolean;
  hasMore: boolean;
  nextOffset?: number;
}
/** No shell, no user flags/config/preprocessors; fixed binary and bounded streaming output. */
export async function searchProject(
  input: SearchInput,
  context: ToolContext,
  files = false,
  commands?: PluginCommandExecution["command"],
): Promise<SearchResult> {
  context.signal.throwIfAborted();
  if (!commands) throw new Error("Host process commands unavailable");
  const { rgPath } = await import("@vscode/ripgrep");
  const { root, target } = await readTarget(
    context.workspacePath!,
    input.path ?? ".",
    commands,
  );
  const offset = input.offset ?? 0,
    limit = input.limit ?? 50;
  const args = [
    "--no-config",
    "--no-follow",
    "--hidden",
    "--sort",
    "path",
    "--color",
    "never",
    "--max-filesize",
    "16M",
  ];
  if (input.glob) args.push("--glob", input.glob);
  for (const name of excluded) args.push("--glob", `!**/${name}/**`);
  if (files) args.push("--files", "--null");
  else {
    args.push("--json");
    if (!input.regex) args.push("--fixed-strings");
    if (input.caseSensitive === false) args.push("--ignore-case");
    args.push("--regexp", input.pattern!);
  }
  args.push("--", target);
  const resource = (await commands.execute("yomni.process.start", {
    mode: "pipe",
    lifetime: "request",
    executable: isRemotePath(root) ? "rg" : rgPath,
    args,
    cwd: root,
    timeoutMs: 10000,
    maxBufferChars: 9 * 1024 * 1024,
    env: { RIPGREP_CONFIG_PATH: "" },
  })) as ProcessSnapshot;
  let pending = "",
    error = "",
    seen = 0,
    size = 0,
    responseSize = 0,
    stopped = false;
  const results: (Match | string)[] = [];
  const stop = () => {
    stopped = true;
  };
  const accept = (line: string) => {
    if (stopped || !line) return;
    let path: string, match: Match | undefined;
    if (files) path = line;
    else {
      const message = JSON.parse(line);
      if (
        message.type !== "match" ||
        typeof message.data.path.text !== "string" ||
        typeof message.data.lines.text !== "string"
      )
        return;
      path = message.data.path.text;
      const text = message.data.lines.text.replace(/\r?\n$/, "");
      match = {
        path: "",
        line: message.data.line_number,
        text: text.slice(0, 500),
        lineTruncated: text.length > 500,
      };
    }
    const local = relative(
      root,
      isRemotePath(root) && path.startsWith("/")
        ? workspaceUri(remotePath(root).profileId, path)
        : path,
    ).replaceAll("\\", "/");
    if (local.startsWith("../") || isAbsolute(local))
      throw new Error("Search result outside project");
    if (seen++ < offset) return;
    const result = match ? { ...match, path: local } : local;
    const length = JSON.stringify(result).length;
    if (results.length >= limit || responseSize + length > 16000) {
      stop();
      return;
    }
    responseSize += length;
    results.push(result);
  };
  let cursor = 0;
  try {
    for (;;) {
      context.signal.throwIfAborted();
      const result = (await commands.execute("yomni.process.read", {
        processId: resource.processId,
        cursor,
        maxChars: 65536,
        waitMs: 1000,
      })) as ProcessReadResult;
      cursor = result.nextCursor;
      if (result.lostOutput)
        throw new Error("Search output buffer advanced; narrow the search");
      for (const chunk of result.chunks) {
        if (chunk.stream === "stderr") {
          error = (error + chunk.data).slice(0, 2000);
          continue;
        }
        if (stopped) continue;
        size += Buffer.byteLength(chunk.data);
        if (size > 8 * 1024 * 1024) {
          stop();
          break;
        }
        pending += chunk.data;
        const separator = files ? "\0" : "\n";
        let end: number;
        while ((end = pending.indexOf(separator)) >= 0) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          accept(line);
        }
        if (pending.length > 128000) stop();
      }
      if (stopped) {
        await commands.execute("yomni.process.stop", {
          processId: resource.processId,
        });
        break;
      }
      if (result.status !== "exited" || result.hasMore) continue;
      if (result.exit?.reason === "timeout")
        throw new Error("Search timed out; narrow the path or pattern");
      if (error || (result.exit?.code !== 0 && result.exit?.code !== 1))
        throw new Error(error || `ripgrep exited ${result.exit?.code}`);
      break;
    }
    context.signal.throwIfAborted();
    if (error) throw new Error(error);
    return {
      ...(files
        ? { files: results as string[] }
        : { matches: results as Match[] }),
      backend: "ripgrep",
      truncated: stopped,
      hasMore: stopped,
      ...(stopped && results.length
        ? { nextOffset: offset + results.length }
        : {}),
    };
  } finally {
    await commands
      .execute("yomni.process.release", { processId: resource.processId })
      .catch(() => {});
  }
}
