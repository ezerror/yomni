import type { PluginContext } from "@yomni/plugin-sdk";
import type {
  ProcessReadResult,
  ProcessSnapshot,
} from "@yomni/plugin-sdk/desktop";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import type { HookRule } from "./store";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";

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
  const input = JSON.stringify(payload) + "\n";
  const windows =
    !isRemotePath(context.workspacePath) && process.platform === "win32";
  const started = (await commands.execute("yomni.process.start", {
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
    // A refused pipe delivery can be an intentional early close. The host keeps
    // the process alive; always collect its real exit/output under the same deadline.
    await commands.execute("yomni.process.send-input", {
      processId: started.processId,
      data: input,
    });
    for (;;) {
      context.signal.throwIfAborted();
      const read = (await commands.execute("yomni.process.read", {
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
        .execute("yomni.process.stop", { processId: started.processId })
        .catch(() => {});
  }
}
