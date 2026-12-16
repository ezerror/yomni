import { abortable } from "@yomni/plugin-sdk";
import { CliTransportError } from "../transport/cli-transport-error";
import { RpcRequestError, StdioRpc, type AgentRpc, type RpcMessage } from "../transport/stdio-rpc";

const list = "thread/backgroundTerminals/list";
const terminate = "thread/backgroundTerminals/terminate";
const clean = "thread/backgroundTerminals/clean";
const maximumPages = 32;
const budget = 1250;
type Unconfirmed = "legacy" | "invalid" | "timeout" | "running" | "disconnected" | "unavailable";

class InvalidListing extends Error {}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Only live, routed command items can establish ownership. Codex processId
 * is an opaque per-thread handle, never an OS PID to signal. */
export class CodexBackgroundCommands {
  private readonly threads = new Map<string, Set<string>>();

  observe(message: RpcMessage, thread: string, turn: string) {
    const { id, method, params } = message;
    if (id !== undefined || !turn || !thread || params?.threadId !== thread || params.turnId !== turn) return;
    const item = params.item;
    const itemId = (method === "item/started" || method === "item/completed") && item?.type === "commandExecution"
      ? item.id : method === "item/commandExecution/terminalInteraction" ? params.itemId : undefined;
    if (!text(itemId)) return;
    let items = this.threads.get(thread);
    if (!items) this.threads.set(thread, items = new Set());
    items.add(itemId);
  }

  async finish(rpc: AgentRpc, disconnected: boolean): Promise<Unconfirmed | undefined> {
    if (!this.threads.size) return;
    if (disconnected) return "disconnected";
    const deadline = AbortSignal.timeout(budget);
    const end = performance.now() + budget;
    const call = (method: string, params: object) => {
      deadline.throwIfAborted();
      return abortable(rpc.request<Record<string, unknown>>(method, params,
        Math.max(1, Math.ceil(end - performance.now()))), deadline);
    };
    async function remaining(threadId: string, items: Set<string>) {
      let cursor: string | undefined;
      const seen = new Set<string>();
      const processes = new Map<string, string>();
      for (let page = 0; page < maximumPages; page++) {
        const result = await call(list, { threadId, ...(cursor && { cursor }) });
        if (!Array.isArray(result?.data)) throw new InvalidListing();
        for (const row of result.data) {
          if (!text(row?.itemId) || !text(row?.processId)) throw new InvalidListing();
          const previous = processes.get(row.processId);
          if (previous && previous !== row.itemId) throw new InvalidListing();
          processes.set(row.processId, row.itemId);
        }
        if (result.nextCursor == null)
          return [...processes].filter(([, item]) => items.has(item)).map(([id]) => id);
        if (!text(result.nextCursor) || seen.has(result.nextCursor)) throw new InvalidListing();
        seen.add(result.nextCursor);
        cursor = result.nextCursor;
      }
      throw new InvalidListing();
    }

    let uncertain: Unconfirmed | undefined;
    for (const [threadId, items] of this.threads) {
      try {
        let processes;
        try { processes = await remaining(threadId, items); }
        catch (error) {
          // Only the local private stdio server can use the older, thread-wide
          // method. Its reply cannot prove the terminal list actually emptied.
          if (!(error instanceof RpcRequestError && error.method === list && error.code === -32601 &&
              rpc instanceof StdioRpc)) throw error;
          await call(clean, { threadId });
          uncertain ??= "legacy";
          continue;
        }
        if (!processes.length) continue;
        for (const processId of processes) {
          try { await call(terminate, { threadId, processId }); }
          catch (error) {
            // The command may have exited between listing and termination.
            if (!(error instanceof RpcRequestError)) throw error;
          }
        }
        if ((await remaining(threadId, items)).length) uncertain = "running";
      } catch (error) {
        if (deadline.aborted || (error instanceof CliTransportError && error.code === "CLI_SESSION_TIMEOUT"))
          return "timeout";
        if (error instanceof CliTransportError && error.code === "CLI_SESSION_DISCONNECTED")
          return "disconnected";
        uncertain ??= error instanceof InvalidListing ? "invalid" : "unavailable";
      }
    }
    return uncertain;
  }
}
