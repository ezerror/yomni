import type { AcpActivityProvider } from "./acp-runtime";

type Frame = Record<string, any>;
type Task = { description: string; active: boolean };
type Change = { state: "working" | "pending" | "succeeded" | "failed" | "cancelled"; description: string; text?: string };

function label(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** A Task may be awaiting approval, running beyond end_turn, or already
 * settled. A result-less completion is not a child receipt. */
export class DroidTasks {
  private readonly calls = new Map<string, Task>();
  // Scoped to this prompt. A trailing update may arrive before the parent receipt.
  private readonly settled = new Set<string>();
  private ended = false;

  constructor(private readonly sessionId: string) {}

  get waiting() {
    return this.ended && this.calls.size > 0;
  }

  isSettled(id: string) {
    return this.settled.has(id);
  }

  isTask(update: Frame) {
    return (update.name ?? (this.calls.has(update.toolCallId) ? "Task" : update.title)) === "Task";
  }

  finish(reason: string) {
    this.ended = true;
    for (const [id, call] of this.calls)
      if (reason !== "end_turn" || !call.active) this.calls.delete(id);
    return this.waiting;
  }

  update(params: Frame): Change | undefined {
    const u = params.update;
    const id = u?.toolCallId;
    if (params.sessionId !== this.sessionId || params._meta?.isReplay || u?._meta?.isReplay ||
        typeof id !== "string" || !id || !["tool_call", "tool_call_update"].includes(u.sessionUpdate)) return;
    const prior = this.calls.get(id);
    if (this.isSettled(id) || (this.ended && !prior) || !this.isTask(u)) return;
    const description = label(u.rawInput?.description) || label(u.rawInput?.subagent_type) || prior?.description || "Task";
    const text = typeof u.rawOutput?.text === "string" ? u.rawOutput.text.trim() : undefined;
    if (u.status === "failed" || (u.status === "completed" && text !== undefined)) {
      this.calls.delete(id);
      this.settled.add(id);
      if (u.status === "failed" && !prior?.active) return;
      const stopped = /^Tool execution (?:cancelled by user|was interrupted)$/.test(text ?? "");
      return { description, state: u.status === "completed" ? "succeeded" : stopped ? "cancelled" : "failed",
        ...(text && { text }) };
    }
    if (u.status === "completed") return;
    const link = u._meta?.subagent_session_info;
    const active = !!prior?.active || u.status === "in_progress" || u.status === undefined ||
      (!!link && typeof link === "object" && !Array.isArray(link));
    this.calls.set(id, { description, active });
    return { state: active ? "working" : "pending", description };
  }
}

export const droidActivity: AcpActivityProvider = {
  open(sessionId) {
    const tasks = new DroidTasks(sessionId);
    return {
      children: tasks,
      observe() { return undefined; },
      tool(event, update, params) {
        if (params.sessionId !== sessionId || params._meta?.isReplay || update._meta?.isReplay) return;
        if (tasks.isSettled(update.toolCallId)) return;
        if (!tasks.isTask(update)) return tasks.waiting ? undefined : event;
        const change = tasks.update(params);
        if (!change) {
          if (tasks.waiting) return;
          if (update.status !== "failed") return;
          // A refusal is still a tool failure, but created no child.
          return { ...event, name: "Task", input: {}, output: label(update.rawOutput?.text) || event.output || "" };
        }
        return {
          ...event, name: "Task", input: { description: change.description },
          status: change.state === "succeeded" ? "completed" :
            change.state === "failed" || change.state === "cancelled" ? "failed" : "running",
          output: change.text ?? event.output ?? "",
        };
      },
    };
  },
};
