import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import type { RuntimePorts } from "../adapter";
import type { CodexThreadLease } from "../codex-thread-ownership";
import type { AgentRpc, RpcMessage } from "../transport/stdio-rpc";
import { CodexApprovals } from "./codex-approvals";
import { CodexQuestions } from "./codex-questions";
import { CodexBacklog } from "./codex-backlog";
import { codexTool } from "./tool-events";

type Fields = Record<string, any>;
type Tool = Extract<AgentEvent, { type:"external-tool" }>;
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export function codexThreadId(params: Fields) {
  const ids = [params.threadId, params.thread_id, params.thread?.id].filter(text);
  return new Set(ids).size > 1 ? null : ids[0];
}

export function codexHelperIds(item: Fields | undefined): string[] {
  if (item?.type === "subAgentActivity" && text(item.agentThreadId)) {
    const path = text(item.agentPath) ? item.agentPath.split("/").filter(Boolean) : [];
    return path.length === 1 && path[0] === "root" ? [] : [item.agentThreadId];
  }
  if (item?.type !== "collabAgentToolCall" || !text(item.tool) || !Array.isArray(item.receiverThreadIds)) return [];
  const ids = new Set<string>(item.receiverThreadIds.filter(text));
  return [...ids].filter(id => item.agentsStates?.[id]?.status !== "notFound");
}

export function codexHelperLabel(item: Fields): string | undefined {
  if (item.type === "subAgentActivity" && text(item.agentPath)) {
    const parts = item.agentPath.split("/").filter(Boolean).map(part => part.trim());
    return (parts[0] === "root" ? parts.slice(1) : parts).filter(Boolean).join("/") || undefined;
  }
  if (item.type !== "collabAgentToolCall" || item.tool !== "spawnAgent" || !text(item.prompt)) return;
  const label = item.prompt.trim().replace(/\s+/g, " ");
  if (label.length <= 80) return label || undefined;
  return label.slice(0, 79).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

export function* codexHistoryHelpers(result: Fields) {
  for (const turns of [result.thread?.turns, result.data]) {
    if (!Array.isArray(turns)) continue;
    for (const turn of turns) {
      if (!Array.isArray(turn?.items)) continue;
      for (const item of turn.items) {
        for (const id of codexHelperIds(item)) yield { id, label:codexHelperLabel(item) };
      }
    }
  }
}

type Child = {
  thread: string;
  turn: string;
  id: string;
  label: string | undefined;
  approvals: CodexApprovals;
  questions: CodexQuestions;
  ended: boolean;
  result: string;
};

export type CodexFrame = { message: RpcMessage; child?: Child };

/** A live announcement establishes lineage, not a running turn. Only a
 * matching turn/started may receive client actions or be interrupted. */
export class CodexChildren {
  private readonly announced = new Map<string, string | undefined>();
  private readonly running = new Map<string, Child>();
  private readonly seen = new Set<string>();
  private readonly interrupts = new Set<Promise<unknown>>();
  private readonly checking = new Map<string, CodexBacklog>();
  private resumed = false;
  private closed = false;
  private stopping = false;
  private parentDone = false;
  private outstanding = 0;

  constructor(
    private readonly rpc: AgentRpc,
    private readonly request: ModelRequest,
    private readonly ports: RuntimePorts,
    private readonly lease?: CodexThreadLease,
  ) {}

  get waiting() { return this.outstanding > 0 || this.checking.size > 0; }

  restore(root: string, result: Fields) {
    if (result.thread?.id !== root) return;
    this.resumed = true;
    for (const {id,label} of codexHistoryHelpers(result)) this.announce(id,root,label);
  }

  /** Paginated resumes omit turns. Only probe on a live start, never on
   * historical references. Hold just that thread until its origin is proven. */
  defer(message: RpcMessage, root: string, bytes: number | undefined,
    deliver: (message: RpcMessage, bytes?: number) => void, wake: () => void) {
    if (!this.resumed || this.closed) return false;
    const p = message.params;
    const thread = p?.threadId;
    if (!text(thread) || thread === root) return false;
    const pending = this.checking.get(thread);
    if (pending) {
      pending.push({message},bytes);
      return true;
    }
    if (this.stopping || this.parentDone || this.announced.has(thread) || message.id !== undefined ||
        message.method !== "turn/started" || !text(p?.turn?.id) || p?._meta?.isReplay) return false;
    const buffer = new CodexBacklog(this.rpc);
    this.checking.set(thread,buffer);
    buffer.push({message},bytes);
    const lookup = async () => {
      const result = await this.rpc.request<Fields>("thread/read",{threadId:thread,includeTurns:false},1500)
        .catch(() => undefined);
      if (this.closed) return;
      const source = result?.thread;
      const parent = source?.source?.subAgent?.thread_spawn?.parent_thread_id;
      const valid = source?.id === thread && (parent === root || this.running.has(parent));
      if (valid) this.announced.set(thread,this.announced.get(thread));
      this.checking.delete(thread);
      if (valid) buffer.drainEarly(deliver);
      else buffer.drainEarly(frame => this.refuse(frame));
      wake();
    };
    const task = lookup().catch(() => this.rpc.close());
    this.interrupts.add(task);
    void task.finally(() => this.interrupts.delete(task));
    return true;
  }

  private announce(id: string, root: string, label?: string) {
    if (id !== root && !this.parentDone) this.announced.set(id, this.announced.get(id) ?? label);
  }

  private interrupt(child: Child) {
    const pending = this.rpc.request("turn/interrupt", {threadId:child.thread, turnId:child.turn}, 1500)
      .catch(() => undefined);
    this.interrupts.add(pending);
    void pending.finally(() => this.interrupts.delete(pending));
  }

  stop() {
    if (this.stopping) return;
    this.stopping = true;
    for (const child of this.running.values()) {
      child.approvals.close();
      child.questions.close();
      this.interrupt(child);
    }
  }

  async drain() {
    while (this.interrupts.size) await Promise.all(this.interrupts);
  }

  close() {
    this.closed = true;
    this.checking.clear();
    for (const child of this.running.values()) {
      child.approvals.close(false);
      child.questions.close();
    }
  }

  receive(message: RpcMessage, root: string, parentTurn: string, recovering = false): CodexFrame | undefined {
    const {method, params:p = {}, id} = message;
    const thread = p.threadId;
    if (method === "connection/closed") this.close();
    if (id === undefined && method === "thread/started" && !p._meta?.isReplay && text(thread)) {
      const parent = p.thread?.source?.subAgent?.thread_spawn?.parent_thread_id;
      if (parent === root || this.running.has(parent)) this.announce(thread,root);
    }
    const parentFrame = !thread || thread === root;
    if (!parentFrame && (!this.announced.has(thread) || p._meta?.isReplay || p.item?._meta?.isReplay))
      return this.refuse(message);
    if (!parentFrame && id === undefined && method === "turn/started") {
      const turn = p.turn?.id;
      if (!text(turn) || (this.parentDone && !recovering) || this.running.has(thread)) return;
      const key = JSON.stringify([thread,turn]);
      if (this.seen.has(key)) return;
      try { this.lease?.claim(thread); } catch { return; } // Another chat owns this thread.
      this.seen.add(key);
      const child: Child = {
        thread, turn, label:this.announced.get(thread), id:"codex-helper-" + this.seen.size, result:"", ended:false,
        approvals:new CodexApprovals(this.rpc),
        questions:new CodexQuestions(this.rpc,this.request.signal,this.ports.imageTask ? undefined : this.ports.ask),
      };
      this.running.set(thread,child);
      this.outstanding++;
      if (this.stopping) this.interrupt(child);
      return {message,child};
    }
    const child = this.running.get(thread);
    if (!parentFrame && (!child || this.stopping || (p.turnId && p.turnId !== child.turn)))
      return this.refuse(message);
    if (id === undefined && thread && (method === "item/started" || method === "item/completed") &&
        (!p.turnId || p.turnId === (child?.turn ?? parentTurn)) && !p._meta?.isReplay && !p.item?._meta?.isReplay) {
      const helpers = codexHelperIds(p.item);
      const label = helpers.length ? codexHelperLabel(p.item) : undefined;
      for (const helper of helpers) this.announce(helper,root,label);
    }
    if (!child) {
      if (id === undefined && method === "turn/completed" && p.turn?.id === parentTurn) this.parentDone = true;
      return {message};
    }
    if (method === "turn/completed" && id === undefined) {
      if (p.turn?.id !== child.turn) return;
      child.ended = true;
      this.running.delete(thread);
      child.questions.close();
    }
    if (!child.approvals.receive(message,thread,child.turn)) return;
    if (method === "serverRequest/resolved") child.questions.handle(message,thread,child.turn);
    return {message,child};
  }

  private refuse(message: RpcMessage) {
    if (message.id !== undefined) this.rpc.reject(message.id,"Unknown Codex child thread or turn.");
    return undefined;
  }

  /** Emit only tool rows. Child reasoning, quotas and text never enter the
   * parent stream. The last confirmed answer belongs to the child row. */
  project(child: Child, message: RpcMessage): Tool | undefined {
    const {method,params:p={}} = message;
    if (method === "turn/started" || method === "turn/completed") {
      const done = method === "turn/completed";
      if (done) this.outstanding--;
      return {type:"external-tool", name:"subAgent", id:child.id, executionOrigin:"codex-native",
        input:child.label ? {description:child.label} : {},
        status: !done ? "running" : p.turn?.status === "completed" ? "completed" : "failed",
        output:done ? child.result : ""};
    }
    if (method === "item/completed" && p.item?.type === "agentMessage" &&
        p.item.phase !== "commentary" && typeof p.item.text === "string") child.result = p.item.text;
    const tool = codexTool(method ?? "",p);
    if (tool && tool.name !== "imageGeneration") return {...tool,id:child.id + "/" + tool.id};
  }
}
