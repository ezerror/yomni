import type { AgentEvent, DiagnosticEvent } from "@yomni/contracts";
import type { AgentRpc } from "../transport/stdio-rpc";
import type { AcpActivityProvider } from "./acp-runtime";

type Tool = Extract<AgentEvent, { type: "external-tool" }>;
type Frame = Record<string, any>;
type Kind = "subAgent" | "backgroundTask";
type State = "running" | "completed" | "failed" | "stopped";
type Task = {
  name: Kind;
  id: string;
  description: string;
  tokens?: number;
  state: State;
};
const methods = new Set([
  "session/update",
  "x.ai/session_notification",
  "x.ai/session/update",
]);
function text(v: unknown) {
  return typeof v === "string" ? v.trim() : "";
}
function state(value: unknown): State | undefined {
  switch (value) {
    case "completed":
    case "success":
    case "succeeded":
      return "completed";
    case "pending":
    case "running":
      return "running";
    case "failed":
    case "error":
      return "failed";
    case "stopped":
    case "killed":
    case "cancelled":
      return "stopped";
  }
}
function commandState(value: Frame, snapshot: boolean): State | undefined {
  if (value.explicitly_killed === true || state(value.status) === "stopped")
    return "stopped";
  if (
    text(value.error) ||
    value.signal != null ||
    state(value.status) === "failed"
  )
    return "failed";
  if (Number.isSafeInteger(value.exit_code))
    return value.exit_code === 0 ? "completed" : "failed";
  return snapshot ? "completed" : state(value.status);
}
function result(body: Frame, task: Task) {
  if (task.state === "running" || task.state === "stopped") return "";
  if (task.name === "subAgent")
    return task.state === "completed"
      ? text(body.output)
          .replace(/<subagent_(meta|result)>[\s\S]*?<\/subagent_\1>/g, "")
          .trim()
      : "";
  return text(body.error) || text(body.summary) || text(body.output);
}

// Task ids are scoped to one prompt. A status read or kill can also refer
// to older work, so only explicit launches establish ownership.
export class GrokTasks {
  private readonly tasks = new Map<string, Task>();
  private readonly calls = new Map<string, { name: string; input: Frame }>();
  private readonly rows: Tool[] = [];
  private ended = false;
  constructor(
    private readonly sessionId: string,
    private readonly promptId?: string,
  ) {}
  get waiting() {
    return (
      this.ended && [...this.tasks.values()].some((t) => t.state === "running")
    );
  }
  accepts(method: string) {
    const name = method.replace(/^_/, "");
    return (
      methods.has(name) ||
      name === "x.ai/task_completed" ||
      name === "x.ai/task_backgrounded"
    );
  }
  finish(reason: string) {
    this.ended = true;
    if (reason !== "end_turn")
      for (const [id, t] of this.tasks)
        if (t.state === "running")
          this.record(id, t.name, "stopped", {}, false);
    return this.waiting;
  }
  drain() {
    return this.rows.splice(0);
  }
  async stop(
    rpc: Pick<AgentRpc, "request">,
  ): Promise<DiagnosticEvent | undefined> {
    const sessionId = this.sessionId;
    const replies = await Promise.allSettled(
      [...this.tasks]
        .filter(([, t]) => t.state === "running")
        .map(async ([id, task]) => {
          if (task.name === "subAgent") {
            const reply = await rpc.request<Frame>(
              "_x.ai/subagent/cancel",
              { sessionId, subagentId: id },
              1500,
            );
            const result = reply?.result;
            return (
              reply?.error == null &&
              result?.subagentId === id &&
              (result.cancelled === true ||
                ["cancelled", "not_found", "already_finished"].includes(
                  result.outcome?.kind,
                ))
            );
          }
          const reply = await rpc.request<Frame>(
            "_x.ai/task/kill",
            { sessionId, taskId: id },
            1500,
          );
          return (
            reply?.error == null &&
            reply?.result?.taskId === id &&
            ["killed", "already_exited", "not_found"].includes(
              reply.result.outcome,
            )
          );
        }),
    );
    if (replies.some((r) => r.status === "rejected" || !r.value))
      return {
        level: "warn",
        operation: "cli.grok.child-stop",
        code: "UNAVAILABLE",
      };
  }
  private record(
    key: unknown,
    name: Kind,
    next: State | undefined,
    body: Frame,
    launch: boolean,
  ) {
    const id = text(key);
    if (!id) return;
    const known = this.tasks.get(id);
    if (!known && (this.ended || !launch || !next)) return;
    if (known && (known.name !== name || known.state !== "running")) return;
    const label =
      text(body.monitor_description) ||
      text(body.description) ||
      text(body.subagent_type) ||
      text(body.display_command) ||
      text(body.command);
    const task: Task = known ?? {
      id: "grok:" + name + ":" + this.tasks.size,
      name,
      description: label,
      state: "running",
    };
    const tokens = body.tokens_used;
    const progress =
      Number.isSafeInteger(tokens) &&
      tokens > 0 &&
      tokens !== (task.tokens ?? 0);
    const renamed = !!label && !task.description;
    if (known && (!next || task.state === next) && !renamed && !progress)
      return;
    if (progress) task.tokens = tokens;
    if (renamed) task.description = label;
    if (next) task.state = next;
    this.tasks.set(id, task);
    this.rows.push({
      type: "external-tool",
      id: task.id,
      name,
      input: {
        description: task.description,
        ...(task.tokens && { tokens: task.tokens }),
        ...(task.state === "stopped" && { cancelled: true }),
      },
      status: task.state === "stopped" ? "failed" : task.state,
      output: result(body, task),
      ...(name === "backgroundTask" &&
        Number.isSafeInteger(body.exit_code) && {
          commandOutcome: { exitCode: body.exit_code },
        }),
    });
  }
  private toolUpdate(u: Frame) {
    const id = text(u.toolCallId);
    if (!id) return;
    const prior = this.calls.get(id);
    const name =
      text(u._meta?.["x.ai/tool"]?.name) || prior?.name || text(u.title);
    const input = u.rawInput ?? prior?.input ?? {};
    if (!this.ended) this.calls.set(id, { name, input });
    if (u.status !== "completed") return;
    const out = u.rawOutput;
    if (name === "spawn_subagent") {
      const description =
        text(input.description) ||
        text(input.prompt).split("\n")[0]?.slice(0, 80);
      if (out?.type === "SubagentCompleted")
        this.record(
          out.subagent_id,
          "subAgent",
          "completed",
          { ...out, description },
          true,
        );
      else if (out?.type === "Text") {
        const key = /^subagent_id:\s*(\S+)\s*$/m.exec(text(out.text))?.[1];
        this.record(key, "subAgent", "running", { description }, true);
      }
    } else if (out?.type === "BackgroundTaskStarted") {
      this.record(
        out.task_id,
        "backgroundTask",
        "running",
        { ...input, ...out },
        true,
      );
    } else if (out?.type === "TaskOutput" || out?.type === "KillTask") {
      const entries = out.MultiResult?.results ?? [out.Result];
      if (!Array.isArray(entries)) return;
      for (const item of entries) {
        const task = this.tasks.get(text(item?.task_id));
        if (!task) continue;
        const agent = /^\[subagent[:\]]/.test(text(item.command));
        if (agent !== (task.name === "subAgent")) continue;
        const next =
          out.type === "KillTask"
            ? item.outcome === "killed"
              ? "stopped"
              : undefined
            : agent
              ? state(item.status)
              : commandState(item, false);
        if (next) this.record(item.task_id, task.name, next, item, false);
      }
    } else if (name === "kill_command_or_subagent" && out == null) {
      for (const key of [
        input.task_id,
        ...(Array.isArray(input.task_ids) ? input.task_ids : []),
      ]) {
        const known = this.tasks.get(text(key));
        if (known) this.record(key, known.name, "stopped", {}, false);
      }
    }
  }
  observe(method: string, params: Frame) {
    const name = method.replace(/^_/, "");
    const u = params.update;
    if (
      !u ||
      params.sessionId !== this.sessionId ||
      params._meta?.isReplay ||
      u._meta?.isReplay ||
      (u.parent_prompt_id != null && u.parent_prompt_id !== this.promptId) ||
      (u.prompt_id != null && u.prompt_id !== this.promptId)
    )
      return;
    if (
      name === "x.ai/task_backgrounded" &&
      u.sessionUpdate === "task_backgrounded"
    ) {
      if (!/^\[subagent[:\]]/.test(text(u.command)))
        this.record(u.task_id, "backgroundTask", "running", u, true);
    } else if (
      name === "x.ai/task_completed" &&
      u.sessionUpdate === "task_completed"
    ) {
      const task = u.task_snapshot;
      if (task)
        this.record(
          task.task_id,
          "backgroundTask",
          commandState(task, true),
          task,
          false,
        );
    } else if (methods.has(name)) {
      switch (u.sessionUpdate) {
        case "subagent_spawned":
          this.record(u.subagent_id, "subAgent", "running", u, true);
          break;
        case "subagent_progress":
          this.record(u.subagent_id, "subAgent", undefined, u, false);
          break;
        case "subagent_finished":
          this.record(u.subagent_id, "subAgent", state(u.status), u, false);
          break;
        case "tool_call":
        case "tool_call_update":
          this.toolUpdate(u);
          break;
      }
    }
  }
  tool(event: Tool) {
    const call = this.calls.get(event.id);
    if (!call?.name) return event;
    return { ...event, name: call.name, input: call.input };
  }
}

export const grokActivity: AcpActivityProvider = {
  open(sessionId, promptId) {
    const children = new GrokTasks(sessionId, promptId);
    return {
      children,
      observe(method, params) {
        children.observe(method, params);
        return undefined;
      },
      tool: (event) => children.tool(event),
    };
  },
};
