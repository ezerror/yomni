import type {
  PluginContext,
  ProcessReadResult,
  ProcessSnapshot,
  ToolContext,
} from "@anypal/plugin-sdk";
import type { HookRule } from "./store";
import { isRemotePath } from "@anypal/plugin-sdk/workspace-path";

export interface HookOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Run commands only through the host's workspace-bound process capability. */
export async function runHookCommand(
  host: PluginContext,
  rule: HookRule,
  context: ToolContext,
  payload: unknown,
): Promise<HookOutcome> {
  if (!context.projectId || !context.workspacePath || !host.command)
    throw new Error("钩子执行需要已绑定的项目工作区");
  const commands = host.command(context);
  const windows =
    !isRemotePath(context.workspacePath) && process.platform === "win32";
  const started = (await commands.execute("pal.process.start", {
    mode: "pipe",
    executable: windows ? "powershell.exe" : "/bin/sh",
    args: windows
      ? ["-NoProfile", "-NonInteractive", "-Command", rule.command]
      : ["-c", rule.command],
    cwd: context.workspacePath,
    stdin: true,
    scope: "session",
    lifetime: "request",
    timeoutMs: rule.timeoutMs,
    maxBufferChars: 65536,
  })) as ProcessSnapshot;
  let cursor = 0;
  let stdout = "",
    stderr = "";
  try {
    const input = JSON.stringify(payload) + "\n";
    if (input.length > 65536) throw new Error("钩子事件 JSON 过大");
    try {
      await commands.execute("pal.process.write", {
        processId: started.processId,
        data: input,
      });
    } catch (error) {
      const snapshot = (await commands.execute("pal.process.read", {
        processId: started.processId,
        maxChars: 1,
      })) as ProcessReadResult;
      if (snapshot.status !== "exited") throw error;
    }
    await commands.execute("pal.process.close-stdin", {
      processId: started.processId,
    });
    for (;;) {
      context.signal.throwIfAborted();
      const read = (await commands.execute("pal.process.read", {
        processId: started.processId,
        cursor,
        maxChars: 32768,
        waitMs: 1000,
      })) as ProcessReadResult;
      cursor = read.nextCursor;
      if (read.lostOutput) throw new Error("钩子输出超出限制");
      for (const chunk of read.chunks) {
        if (chunk.stream === "stdout") stdout += chunk.data;
        else stderr += chunk.data;
      }
      if (stdout.length + stderr.length > 65536)
        throw new Error("钩子输出超出限制");
      if (read.status === "exited" && !read.hasMore)
        return {
          code: read.exit?.code ?? null,
          stdout,
          stderr,
          timedOut: read.exit?.reason === "timeout",
        };
    }
  } finally {
    if (!context.signal.aborted)
      await commands
        .execute("pal.process.stop", { processId: started.processId })
        .catch(() => {});
  }
}
