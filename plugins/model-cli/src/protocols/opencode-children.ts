import type { AgentEvent } from "@yomni/contracts";
import { acpTool } from "./tool-events";
import { openCodeToolFormat } from "./acp-tool-format";

type Tool = Extract<AgentEvent, { type: "external-tool" }>;
type Fields = Record<string, any>;
type Run = {
  id: string;
  parent: string;
  label: string;
  messageId?: string;
  text: string;
  afterTool: boolean;
  visible: boolean;
  tools: Map<string, { id: string; title: string; input: unknown }>;
};
type Evidence =
  | { type: "live"; runId?: string }
  | {
      type: "ended";
      runId: string;
      outcome: "succeeded" | "failed" | "cancelled";
      lastMessage?: string;
    };

export function shortMessage(value: unknown) {
  if (
    typeof value !== "string" ||
    /(?:\n\s*at\s|RemoteHostError|\bauthorization\s*:|\bbearer\s)/i.test(value)
  )
    return "";
  return value.replace(/\s+/g, " ").trim().slice(0, 512);
}

export class OpenCodeChildren {
  private readonly active = new Map<string, Run>();
  private readonly owners = new Map<string, string>();
  private readonly created = new Map<string, string>();
  private readonly ended = new Map<string, { status: string; text: string }>();
  private readonly ambiguous = new Set<string>();
  private readonly rows: Tool[] = [];
  private sequence = 0;
  private settled = false;
  constructor(private readonly root: string) {}

  get waiting() {
    return this.settled && this.active.size > 0;
  }
  live() {
    return [...this.active.keys()];
  }
  drain() {
    return this.rows.splice(0);
  }
  accepts(method: string) {
    return (
      method === "opencode/session/child_update" ||
      method === "_opencode/session/child_update"
    );
  }

  private publish(run: Run, status: Tool["status"], output = "") {
    run.visible = true;
    this.rows.push({
      type: "external-tool",
      name: "subAgent",
      id: run.id,
      input: { description: run.label },
      status,
      output,
    });
  }

  finish(reason: string) {
    this.settled = true;
    if (reason !== "end_turn") this.active.clear();
    for (const run of this.active.values())
      if (!run.visible) this.publish(run, "running");
    return this.waiting;
  }

  observe(method: string, params: Fields): Evidence | undefined {
    if (!this.accepts(method)) return;
    const {
      rootSessionId,
      childSessionId: id,
      parentSessionId: parent,
      type,
      status,
      update,
    } = params;
    if (
      rootSessionId !== this.root ||
      typeof id !== "string" ||
      !id.trim() ||
      id === this.root ||
      id === parent ||
      typeof parent !== "string" ||
      params._meta?.isReplay ||
      update?._meta?.isReplay ||
      (this.owners.has(id) && this.owners.get(id) !== parent)
    )
      return;
    const run = this.active.get(id);
    if (
      !run &&
      (this.settled || (parent !== this.root && !this.active.has(parent)))
    )
      return;
    if (type === "status" && (status === "created" || status === "running")) {
      if (run) return;
      this.owners.set(id, parent);
      if (this.ended.delete(id)) this.ambiguous.add(id);
      if (status === "created") {
        this.created.set(id, shortMessage(params.title));
        return;
      }
      const next: Run = {
        id: "opencode-helper-" + ++this.sequence,
        parent,
        label: shortMessage(params.title) || this.created.get(id) || "OpenCode",
        text: "",
        afterTool: false,
        visible: false,
        tools: new Map(),
      };
      this.created.delete(id);
      this.active.set(id, next);
      if (parent !== this.root) this.publish(next, "running");
      return { type: "live", runId: next.id };
    }
    // A late update on reattach is evidence of activity, never proof of a new run.
    if (!run)
      return type === "update" && update?.sessionUpdate === "tool_call"
        ? { type: "live" }
        : undefined;
    if (type === "status") {
      if (
        status !== "completed" &&
        status !== "failed" &&
        status !== "interrupted"
      )
        return;
      this.active.delete(id);
      const value =
        status === "failed"
          ? shortMessage(params.error?.message)
          : status === "completed" && !run.afterTool
            ? run.text.trim()
            : "";
      const text =
        value.length > 512
          ? value.slice(0, 511).replace(/[\uD800-\uDBFF]$/, "") + "…"
          : value;
      if (parent === this.root && !this.ambiguous.has(id))
        this.ended.set(id, { status, text });
      if (run.visible)
        this.publish(
          run,
          status === "completed" ? "completed" : "failed",
          text,
        );
      return {
        type: "ended",
        runId: run.id,
        outcome:
          status === "completed"
            ? "succeeded"
            : status === "failed"
              ? "failed"
              : "cancelled",
        ...(text && { lastMessage: text }),
      };
    }
    if (type !== "update") return;
    if (update?.sessionUpdate === "tool_call") run.afterTool = true;
    if (
      update?.sessionUpdate === "agent_message_chunk" &&
      update.content?.type === "text" &&
      typeof update.content.text === "string" &&
      update.content.text
    ) {
      const key = typeof update.messageId === "string" ? update.messageId : "";
      if (key !== run.messageId || (!key && run.afterTool)) run.text = "";
      run.messageId = key;
      run.afterTool = false;
      run.text = (run.text + update.content.text).slice(0, 513);
    }
    if (
      update?.sessionUpdate === "tool_call" ||
      update?.sessionUpdate === "tool_call_update"
    ) {
      const key = update.toolCallId;
      if (typeof key !== "string" || !key) return;
      const old = run.tools.get(key);
      if (!old && !run.visible && !shortMessage(update.title)) return;
      const prefix = (shortMessage(params.title) || run.label) + ": ";
      const title = shortMessage(update.title) || old?.title || "tool";
      const context = {
        id: old?.id ?? run.id + "/tool-" + (run.tools.size + 1),
        title: title.startsWith(prefix) ? title.slice(prefix.length) : title,
        input: update.rawInput ?? old?.input ?? {},
      };
      run.tools.set(key, context);
      const row = acpTool(
        {
          ...update,
          title: context.title,
          rawInput: context.input,
          toolCallId: context.id,
        },
        openCodeToolFormat,
      );
      if (row) this.rows.push(row);
    }
  }

  tool(event: Tool, update: Fields): Tool {
    const metadata = update.rawOutput?.metadata;
    const id = metadata?.sessionID;
    if (event.status === "running" || typeof id !== "string") return event;
    // The parent's launch receipt can establish execution before the
    // separate running notification arrives. A bare created frame cannot.
    if (
      event.status === "completed" &&
      metadata.status === "running" &&
      this.created.has(id) &&
      this.owners.get(id) === this.root &&
      !update._meta?.isReplay
    )
      this.observe("opencode/session/child_update", {
        rootSessionId: this.root,
        parentSessionId: this.root,
        childSessionId: id,
        type: "status",
        status: "running",
      });
    const result = this.ended.get(id);
    if (!result) return event;
    this.ended.delete(id);
    if (
      result.status !== event.status ||
      metadata.status !== result.status ||
      !result.text ||
      metadata.truncated === true
    )
      return event;
    // A matching parent can unwrap the child's reply, but must retain any extra detail.
    const wrapper =
      '<subagent sessionID="' +
      id +
      '" state="' +
      result.status +
      '">\n' +
      result.text +
      "\n</subagent>";
    if (
      event.output &&
      event.output.trim().replaceAll("\r\n", "\n") !== wrapper
    )
      return event;
    return { ...event, output: result.text };
  }
}
