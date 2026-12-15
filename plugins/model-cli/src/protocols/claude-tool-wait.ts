import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ModelRequest } from "@yomni/contracts";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import type { RuntimePorts } from "../adapter";
import { claudeEntryId } from "./claude-edit";
import { readClaudeToolReturnWithoutRequest } from "./claude-tool-return-without-request";

const quietMs = 10 * 60_000;

export function claudeTranscriptPath(home: string, cwd: string, threadId: string) {
  if (!cwd || isRemotePath(cwd) || !claudeEntryId(threadId)) return;
  return join(home, "projects", resolve(cwd).replace(/[^a-z0-9]/gi, "-"), threadId + ".jsonl");
}

/** Observe only the active local transcript. No scanning, no interrupt or
 * resend. A new stream frame invalidates even a check already reading disk. */
export function claudeToolWait(request: ModelRequest, threadId: string, ports: RuntimePorts) {
  const { diagnostic } = ports;
  const cwd = request.workspacePath;
  if (!diagnostic || !cwd) return;
  const home = ports.apiRoute?.home ?? (process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"));
  const transcriptPath = claudeTranscriptPath(home, cwd, threadId);
  if (!transcriptPath) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    if (timer) clearTimeout(timer);
    timer = undefined;
  }
  const observe = (frame: Record<string, unknown>) => {
    if (frame.parent_tool_use_id || (frame.session_id && frame.session_id !== threadId)) return;
    if (frame.type === "system" && frame.status !== "compacting" && frame.subtype !== "compact_boundary") return;
    if (frame.type === "rate_limit_event" || frame.type === "keep_alive") return;
    cancel();
    if (frame.type !== "user" || frame.session_id !== threadId) return;
    const blocks = (frame.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(blocks) || !blocks.length || !blocks.every(block =>
      block?.type === "tool_result" && typeof block.tool_use_id === "string" && block.tool_use_id)) return;
    const toolIds = blocks.map(block => block.tool_use_id as string);
    const stillWanted = () => timer === scheduled && !request.signal.aborted;
    const scheduled = setTimeout(() => {
      void readClaudeToolReturnWithoutRequest({ transcriptPath, stillWanted, quietMs, toolIds })
        .then(at => {
          if (at !== null && stillWanted()) diagnostic({
            operation: "cli.claude.tool-return-no-request", level: "warn", durationMs: Date.now() - at,
          }, request.sessionId);
        }).catch(() => { /* Diagnostics never change the turn. */ });
    }, quietMs + 1_000);
    timer = scheduled;
  };
  return { observe, cancel };
}
