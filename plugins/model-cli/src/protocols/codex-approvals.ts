import type { AgentRpc, RpcId, RpcMessage } from "../transport/stdio-rpc";

const approvalMethods = new Set(["item/commandExecution/requestApproval", "item/fileChange/requestApproval"]);

type Pending = { message: RpcMessage; controller: AbortController };

/** Observe withdrawals on receipt. The generator can be suspended at the tool
 * row or inside the approval UI, so queued notifications alone are too late. */
export class CodexApprovals {
  private readonly pending = new Map<RpcId, Pending>();
  private readonly settled = new Set<RpcId>();
  private readonly finished = new Map<string, Set<string>>();
  private readonly earlyEnds = new Set<string>();
  private closed = false;

  constructor(private readonly rpc: AgentRpc) {}

  receive(message: RpcMessage, thread: string, turn: string) {
    const { id, method, params = {} } = message;
    if (id === undefined) {
      if (method === "connection/closed") this.close(false);
      if (method === "serverRequest/resolved") {
        if (thread && turn && thread === params.threadId && (params.turnId == null || params.turnId === turn) &&
            (typeof params.requestId === "string" || typeof params.requestId === "number"))
          this.settled.add(params.requestId);
        const entry = this.pending.get(params.requestId);
        if (entry && entry.message.params?.threadId === params.threadId &&
            (params.turnId == null || params.turnId === (entry.message.params?.turnId ?? turn)))
          this.withdraw(params.requestId, entry);
      }
      // A command can finish before its serverRequest/resolved arrives.
      // Match the item and kind, never the command text or the current tool row.
      if (method === "item/completed" && turn && thread && params.threadId === thread && params.turnId === turn) {
        const item = params.item;
        if (typeof item?.id === "string" && item.id && (item.type === "commandExecution" || item.type === "fileChange")) {
          const approval = "item/" + item.type + "/requestApproval";
          const finished = this.finished.get(approval) ?? new Set<string>();
          finished.add(item.id);
          this.finished.set(approval, finished);
          for (const [requestId, entry] of this.pending) {
            if (entry.message.method === approval && entry.message.params?.itemId === item.id)
              this.withdraw(requestId, entry);
          }
        }
      }
      if (method === "turn/completed" && thread && typeof params.turn?.id === "string" &&
          (!params.threadId || params.threadId === thread)) {
        if (!turn) this.earlyEnds.add(params.turn.id);
        else if (params.turn.id === turn) this.close(false);
      }
      return true;
    }
    if (!method || !approvalMethods.has(method)) return true;
    if (this.closed || id === null || !thread || params.threadId !== thread ||
        (turn && params.turnId != null && params.turnId !== turn)) {
      this.rpc.reject(id, "This approval does not belong to the active Codex turn.");
      return false;
    }
    if (this.pending.has(id) || this.settled.has(id) || this.finished.get(method)?.has(params.itemId)) return false;
    this.pending.set(id, {message, controller:new AbortController()});
    return true;
  }

  private withdraw(id: RpcId, entry: Pending) {
    this.pending.delete(id);
    entry.controller.abort();
  }

  started(turn: string) {
    for (const [id, entry] of this.pending) {
      const target = entry.message.params?.turnId;
      if (target != null && target !== turn) {
        this.withdraw(id, entry);
        this.rpc.reject(id, "Unknown Codex turn.");
      }
    }
    if (this.earlyEnds.has(turn)) this.close(false);
    this.earlyEnds.clear();
  }

  isApproval(message: RpcMessage) {
    return message.id !== undefined && !!message.method && approvalMethods.has(message.method);
  }

  withdrawn(message: RpcMessage) {
    return this.isApproval(message) && this.pending.get(message.id!)?.message !== message;
  }

  async answer(message: RpcMessage, decide: (signal: AbortSignal) => Promise<boolean>) {
    const { id } = message;
    if (id === undefined) return;
    const entry = this.pending.get(id);
    if (!entry || entry.message !== message) return;
    const { signal } = entry.controller;
    let cancel!: () => void;
    const withdrawn = new Promise<undefined>(resolve => { cancel = () => resolve(undefined); });
    signal.addEventListener("abort", cancel, { once:true });
    let allow;
    try {
      allow = await Promise.race([withdrawn, decide(signal)]);
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    if (signal.aborted) return;
    this.pending.delete(id);
    this.settled.add(id);
    this.rpc.reply(id, { decision: allow ? "accept" : "decline" });
  }

  close(refuse = true) {
    this.closed = true;
    for (const [id, entry] of this.pending) {
      this.withdraw(id, entry);
      if (refuse) this.rpc.reject(id, "The Codex turn is no longer active.");
    }
  }
}
