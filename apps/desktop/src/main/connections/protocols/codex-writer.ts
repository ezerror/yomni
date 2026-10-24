import { setTimeout as delay } from "node:timers/promises";
import type { AgentRpc } from "../transport/stdio-rpc";
import type { ThreadBinding } from "../adapter";

export const writerConflict = (error: unknown): error is Error =>
  error instanceof Error && /already has an active writer/i.test(error.message);
export function writerBusy(threadId: string) {
  return new Error(
    `CODEX_THREAD_BUSY: Codex 线程 ${threadId} 被其他客户端占用；请结束对应 Codex 任务或新建对话。没有重复提交本次请求。`,
  );
}

/** A fork copies confirmed history, never steals a live writer or replays an uncertain turn. */
export async function resumeCodexThread(
  rpc: AgentRpc,
  params: Record<string, unknown>,
  binding: ThreadBinding,
  lastUserText: string | undefined,
  signal: AbortSignal,
): Promise<{ thread: { id: string; turns?: any[] } }> {
  try {
    return await codexWriterRequest(rpc, "thread/resume", params, signal);
  } catch (error) {
    if (!writerConflict(error)) throw error;
    signal.throwIfAborted();
    if (binding.pending) throw writerBusy(binding.threadId);
    let lastTurnId = binding.lastTurnId;
    if (!lastTurnId) {
      // Older bindings did not record turn IDs: migrate only an exact completed user input match.
      const read = await rpc.request<any>("thread/read", {
        threadId: binding.threadId,
        includeTurns: true,
      });
      const turn = read.thread?.turns?.at(-1);
      const text = turn?.items
        ?.filter((item: any) => item.type === "userMessage")
        .flatMap((item: any) => item.content ?? [])
        .filter((item: any) => item.type === "text")
        .map((item: any) => item.text)
        .join("\n");
      if (
        turn?.status !== "completed" ||
        !lastUserText ||
        (text !== lastUserText && text !== `user: ${lastUserText}`)
      )
        throw writerBusy(binding.threadId);
      lastTurnId = turn.id;
    }
    signal.throwIfAborted();
    return await rpc.request("thread/fork", {
      ...params,
      threadId: binding.threadId,
      lastTurnId,
      excludeTurns: true,
    });
  }
}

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
