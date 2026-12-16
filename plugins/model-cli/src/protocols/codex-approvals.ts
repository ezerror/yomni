import type { AgentRpc, RpcId, RpcMessage } from "../transport/stdio-rpc";

const command = "item/commandExecution/requestApproval";
const file = "item/fileChange/requestApproval";
const elicitation = "mcpServer/elicitation/request";

// Codex also uses elicitation for ordinary forms and URL challenges. Only
// an explicitly identified, turn-bound action with no inputs is an approval.
function mcpApproval(params: NonNullable<RpcMessage["params"]>) {
  if (params._meta?.codex_approval_kind !== "mcp_tool_call" ||
      (params.mode !== undefined && params.mode !== "form") ||
      ![params.turnId, params.serverName, params.message].every(v => typeof v === "string" && v.trim()))
    return false;
  const schema = params.requestedSchema;
  if (schema == null) return true;
  return schema.type === "object" && schema.properties != null &&
    typeof schema.properties === "object" && !Array.isArray(schema.properties) &&
    !Object.keys(schema.properties).length &&
    (schema.required === undefined || (Array.isArray(schema.required) && !schema.required.length));
}

// A yielded terminal can ask for input or network access long after the
// command item ended. Only its callback, the turn, or a close settles it.
export function independentCallback(message: RpcMessage) {
  return message.method === command && (message.params?.kind === "writeStdin" ||
    message.params?.networkApprovalContext != null);
}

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
        if (typeof item?.id === "string" && item.id &&
            (item.type === "commandExecution" || item.type === "fileChange" || item.type === "mcpToolCall")) {
          const approval = item.type === "mcpToolCall" ? elicitation : "item/" + item.type + "/requestApproval";
          const finished = this.finished.get(approval) ?? new Set<string>();
          finished.add(item.id);
          this.finished.set(approval, finished);
          for (const [requestId, entry] of this.pending) {
            if (entry.message.method === approval && entry.message.params?.itemId === item.id &&
                !independentCallback(entry.message))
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
    if (!method || !this.isApproval(message)) return true;
    if (this.closed || id === null || !thread || params.threadId !== thread ||
        (turn && params.turnId != null && params.turnId !== turn)) {
      this.rpc.reject(id, "This approval does not belong to the active Codex turn.");
      return false;
    }
    if (this.pending.has(id) || this.settled.has(id) ||
        (!independentCallback(message) && this.finished.get(method)?.has(params.itemId))) return false;
    this.pending.set(id, {message, controller:new AbortController()});
    return true;
  }

  private withdraw(id: RpcId, entry: Pending) {
    this.pending.delete(id);
    this.settled.add(id);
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
    const { id, method, params = {} } = message;
    return id !== undefined && (method === command || method === file ||
      (method === elicitation && mcpApproval(params)));
  }

  prompt(message: RpcMessage) {
    const params = message.params ?? {};
    return message.method === elicitation ? { serverName: params.serverName, message: params.message } : params;
  }

  withdrawn(message: RpcMessage) {
    return this.isApproval(message) && this.pending.get(message.id!)?.message !== message;
  }

  async answer(message: RpcMessage, decide: (signal: AbortSignal) => Promise<boolean>) {
    const { id } = message;
    if (id === undefined) return;
    const entry = this.pending.get(id);
    if (!entry || entry.message !== message) return;
    // Older servers omit this field. A one-shot decision must never grant
    // access to the whole session or apply an exec/network policy change.
    const offered: unknown = message.method === command ? message.params?.availableDecisions : null;
    const available = (value: string) => offered == null || (Array.isArray(offered) && offered.includes(value));
    const { signal } = entry.controller;
    let cancel!: () => void;
    const withdrawn = new Promise<undefined>(resolve => { cancel = () => resolve(undefined); });
    signal.addEventListener("abort", cancel, { once:true });
    let allow;
    try {
      allow = available("accept") && await Promise.race([withdrawn, decide(signal)]);
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    if (signal.aborted) return;
    this.pending.delete(id);
    this.settled.add(id);
    if (message.method === elicitation) {
      this.rpc.reply(id, allow
        ? { action: "accept", content: null, _meta: null }
        : { action: "cancel", content: null, _meta: { codex_approval_cancellation_reason: "user" } });
      return;
    }
    const decision = allow ? "accept" : ["decline", "cancel"].find(available);
    if (decision) this.rpc.reply(id, { decision });
    else this.rpc.reject(id, "The offered decisions cannot represent this one-time approval.");
  }

  close(refuse = true) {
    this.closed = true;
    for (const [id, entry] of this.pending) {
      this.withdraw(id, entry);
      if (refuse) this.rpc.reject(id, "The Codex turn is no longer active.");
    }
  }
}
