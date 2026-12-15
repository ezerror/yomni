import type { AcpActivityProvider } from "./acp-runtime";

interface ChildRun {
  messageId?: string;
  text: string;
  afterTool: boolean;
}

function shortMessage(value: unknown) {
  if (typeof value !== "string" || /(?:\n\s*at\s|RemoteHostError|\bauthorization\s*:|\bbearer\s)/i.test(value))
    return "";
  return value.replace(/\s+/g, " ").trim().slice(0, 512);
}

/** Only use a child's result when the parent tool explicitly names it.
 * A child can run repeatedly under one id, including within one prompt. */
export const openCodeActivity: AcpActivityProvider = {
  clientMeta: { "opencode/child-session-updates": true },
  open(sessionId) {
    const active = new Map<string, ChildRun>();
    const ended = new Map<string, { status: string; text: string }>();
    const ambiguous = new Set<string>();
    let burst = 0;
    let retrying = false;

    function child(params: Record<string, any>) {
      const { childSessionId: id, parentSessionId, rootSessionId, type, status, update } = params;
      if (rootSessionId !== sessionId || parentSessionId !== sessionId ||
          typeof id !== "string" || !id.trim() || id === sessionId || ambiguous.has(id) ||
          params._meta?.isReplay === true) return;
      if (type === "status" && (status === "created" || status === "running")) {
        // When a second run starts before the first parent's confirmation,
        // the shared session id alone cannot identify either reply.
        if (ended.delete(id)) {
          ambiguous.add(id);
          return;
        }
        if (status === "running" && !active.has(id)) active.set(id, { text: "", afterTool: false });
        return;
      }
      const run = active.get(id);
      if (!run) return; // A late frame after reattachment cannot establish a new run.
      if (type === "status") {
        if (status !== "completed" && status !== "failed" && status !== "interrupted") return;
        active.delete(id);
        const text = status === "failed" ? shortMessage(params.error?.message)
          : status === "completed" && !run.afterTool ? run.text.trim() : "";
        ended.set(id, { status, text: text.length > 512 ? text.slice(0, 511) + "…" : text });
      } else if (type === "update" && update?._meta?.isReplay !== true) {
        if (update?.sessionUpdate === "tool_call") run.afterTool = true;
        if (update?.sessionUpdate !== "agent_message_chunk" ||
            update.content?.type !== "text" || typeof update.content.text !== "string" ||
            !update.content.text) return;
        const key = typeof update.messageId === "string" ? update.messageId : "";
        if (key !== run.messageId || (!key && run.afterTool)) run.text = "";
        run.messageId = key;
        run.afterTool = false;
        run.text = (run.text + update.content.text).slice(0, 513);
      }
    }

    return {
      observe(method, params) {
        if (method === "opencode/session/child_update" || method === "_opencode/session/child_update") {
          child(params);
          return;
        }
        const { update } = params;
        if (method !== "session/update" || params.sessionId !== sessionId ||
            update?.sessionUpdate !== "session_info_update" || update._meta?.isReplay === true) return;
        const retry = update._meta?.["opencode/retry"];
        if (retry === null) {
          retrying = false;
          return;
        }
        if (!retry || typeof retry !== "object" || Array.isArray(retry)) return;
        const attempt = Number.isSafeInteger(retry.attempt) && retry.attempt > 0 ? "#" + retry.attempt : "";
        const cause = shortMessage(retry.error?.message);
        const status = Number.isInteger(retry.error?.status) && retry.error.status >= 400 &&
          retry.error.status < 600 ? "HTTP " + retry.error.status : "";
        if (!attempt && !cause && !status) return;
        if (!retrying) burst++;
        retrying = true;
        // One updatable commentary row per burst, separate from the model reply.
        return {
          type: "activity-message", kind: "commentary", id: "provider-retry:" + burst,
          order: burst, done: false,
          text: ["OpenCode ↻", attempt, status, cause].filter(Boolean).join(" · "),
        };
      },
      tool(event, update) {
        const metadata = update.rawOutput?.metadata;
        const id = metadata?.sessionID;
        if (event.status === "running" || typeof id !== "string") return event;
        const result = ended.get(id);
        if (!result) return event;
        ended.delete(id);
        if (result.status !== event.status || metadata.status !== result.status ||
            !result.text || metadata.truncated === true) return event;
        // Preserve detailed parent output. Unwrap only an exact, corroborated
        // reply, never a similarly named tool, a truncated response or a diff.
        const wrapper = '<subagent sessionID="' + id + '" state="' + result.status + '">\n' +
          result.text + '\n</subagent>';
        if (event.output && event.output.trim().replaceAll("\r\n", "\n") !== wrapper) return event;
        return { ...event, output: result.text };
      },
    };
  },
};
