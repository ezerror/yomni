import { setTimeout as delay } from "node:timers/promises";
import type { AgentRpc } from "../transport/stdio-rpc";
import type { ThreadBinding } from "../adapter";
import { codexThreadId } from "./codex-frame-identity";

// A thread ID survives a native revert. Check the newest turn, without
// downloading its items, before appending to a paginated conversation.
export async function verifyCodexResume(
  rpc: AgentRpc, threadId: string, lastTurnId: string, check: () => void,
) {
  check();
  const unconfirmed = "Codex could not confirm the latest history. Reopen the original conversation before sending.";
  const page = await rpc.request<{
    threadId?: string; data?: { id?: string; status?: string }[];
  }>("thread/turns/list", {
    threadId, sortDirection: "desc", limit: 1, itemsView: "notLoaded",
  }, 5000).catch(cause => {
    check();
    throw new Error(unconfirmed, { cause });
  });
  check();
  const thread = codexThreadId(page ?? {});
  const latest = page?.data?.[0];
  if ((thread !== undefined && thread !== threadId) ||
      !Array.isArray(page?.data) || page.data.length !== 1 || latest?.id !== lastTurnId ||
      (latest.status !== "completed" && latest.status !== "interrupted" && latest.status !== "failed"))
    throw new Error(unconfirmed);
}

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
  signal: AbortSignal,
): Promise<{ thread: { id: string; turns?: any[] } }> {
  try {
    const resumed = await codexWriterRequest<{ thread: { id: string; turns?: any[] } }>(
      rpc, "thread/resume", params, signal,
    );
    if (resumed?.thread?.id !== binding.threadId)
      throw new Error("Codex returned a different thread. Reopen the original conversation before sending.");
    return resumed;
  } catch (error) {
    if (binding.requireSameThread || !writerConflict(error)) throw error;
    signal.throwIfAborted();
    if (binding.pending) throw writerBusy(binding.threadId);
    const lastTurnId = binding.lastTurnId;
    if (!lastTurnId) throw writerBusy(binding.threadId);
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
  retryBusy = true,
  beforeRetry?: () => void,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    if (attempt) beforeRetry?.();
    try {
      return await rpc.request<T>(method, params);
    } catch (error) {
      if (
        !retryBusy || attempt >= 4 ||
        !(error instanceof Error) ||
        !/already has an active writer/i.test(error.message)
      )
        throw error;
      beforeRetry?.();
      await delay(100 * 2 ** attempt, undefined, { signal });
    }
  }
}
