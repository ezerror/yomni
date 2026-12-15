import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import type { RuntimePorts } from "../adapter";
import type { CodexThreadLease } from "../codex-thread-ownership";
import type { AgentRpc, RpcMessage } from "../transport/stdio-rpc";
import { CodexApprovals } from "./codex-approvals";
import { CodexQuestions } from "./codex-questions";
import { CodexBacklog } from "./codex-backlog";
import { codexHelperLabel, CodexCollaboration } from "./codex-collaboration";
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
  collaboration: CodexCollaboration;
  questions: CodexQuestions;
  ended: boolean;
  result: string;
};

export type CodexFrame = { message: RpcMessage; child?: Child };

/** A live announcement establishes lineage, not a running turn. Only a
 * matching turn/started may receive client actions or be interrupted. */
export class CodexChildren {
  private readonly announced = new Map<string, string | undefined>();
  private readonly parents = new Map<string, string>();
  private readonly interruptTargets = new Map<string, string | undefined>();
  private readonly settledInterrupts = new Set<string>();
  private readonly interruptedFirst = new Set<string>();
  readonly collaboration = new CodexCollaboration(id=>this.announced.get(id));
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
    // Preserve wire order while a paginated resume is proving the child's owner.
    if (message.id === undefined && p?.item?.type === "subAgentActivity" &&
        p.item.kind === "interrupted" && (message.method === "item/started" || message.method === "item/completed")) {
      const target = this.checking.get(p.item.agentThreadId);
      if (target) {
        target.push({message}, bytes);
        return true;
      }
    }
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
      if (valid) {
        this.announced.set(thread,this.announced.get(thread));
        this.parents.set(thread,parent);
      }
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

  private announce(id: string, root: string, label?: string, parent = root) {
    if (id === root || this.parentDone) return;
    this.announced.set(id, this.announced.get(id) ?? label);
    if (!this.parents.has(id)) this.parents.set(id, parent);
  }

  // A completed interrupt activity is the parent's receipt even when the
  // child never emits turn/completed. A delayed receipt must not close a
  // follow-up turn that has already started on the same thread.
  private interruptedChild(thread: string, turn: string, item: Fields, started: boolean) {
    const target = item.agentThreadId;
    if (!text(item.id) || this.parents.get(target) !== thread) return;
    const key = JSON.stringify([thread, turn, item.id, target]);
    if (this.settledInterrupts.has(key)) return;
    const child = this.running.get(target);
    if (started) {
      if (!this.interruptTargets.has(key)) this.interruptTargets.set(key, child?.turn);
      return;
    }
    this.settledInterrupts.add(key);
    const pinned = this.interruptTargets.has(key);
    const intended = this.interruptTargets.get(key);
    this.interruptTargets.delete(key);
    const alreadyEnded = this.interruptedFirst.delete(target);
    if (!child || (pinned ? intended !== child.turn : alreadyEnded)) return;
    this.running.delete(target);
    child.ended = true;
    child.approvals.close(false);
    child.questions.close();
    return child;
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
      if (parent === root || this.running.has(parent)) this.announce(thread,root,undefined,parent);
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
        collaboration:new CodexCollaboration(id=>this.announced.get(id)),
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
      if (p.item?.type === "subAgentActivity" && p.item.kind === "interrupted") {
        if (!p.turnId || !helpers.length) return;
        const ended = this.interruptedChild(thread, p.turnId, p.item, method === "item/started");
        if (!ended) return;
        return { child: ended, message: { method: "turn/completed", params: {
          threadId: ended.thread, turn: { id: ended.turn, status: "interrupted" },
        } } };
      }
      for (const helper of helpers) {
        if (p.turnId && method === "item/completed" && p.item?.type === "subAgentActivity" &&
            p.item.kind === "interacted" && !this.running.has(helper) && this.parents.get(helper) === thread)
          this.interruptedFirst.delete(helper);
        this.announce(helper,root,label,thread);
      }
    }
    if (!child) {
      if (id === undefined && method === "turn/completed" && p.turn?.id === parentTurn) this.parentDone = true;
      return {message};
    }
    if (method === "turn/completed" && id === undefined) {
      if (p.turn?.id !== child.turn) return;
      child.ended = true;
      if (p.turn.status === "interrupted") this.interruptedFirst.add(thread);
      this.running.delete(thread);
      child.questions.close();
    }
    if (!child.approvals.receive(message,thread,child.turn)) return;
    child.questions.receive(message,thread,child.turn);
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
    const tool = codexTool(method ?? "",p,child.collaboration);
    if (tool && tool.name !== "imageGeneration") return {...tool,id:child.id + "/" + tool.id};
  }
}
