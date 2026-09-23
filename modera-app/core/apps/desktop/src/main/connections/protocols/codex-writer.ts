import { setTimeout as delay } from "node:timers/promises";
import type { AgentRpc } from "../transport/stdio-rpc";

/** A completed turn may briefly retain Codex's writer while its old host exits. */
export async function codexWriterRequest<T>(
  rpc: AgentRpc,
  method: "thread/resume" | "turn/start",
  params: unknown,
  signal: AbortSignal,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await rpc.request<T>(method, params);
    } catch (error) {
      if (
        attempt >= 4 ||
        !(error instanceof Error) ||
        !/already has an active writer/i.test(error.message)
      )
        throw error;
      await delay(100 * 2 ** attempt, undefined, { signal });
    }
  }
}
