import { setTimeout as delay } from "node:timers/promises";
import { RpcRequestError, type AgentRpc } from "../transport/stdio-rpc";
import type { ThreadBinding } from "../adapter";
import { codexThreadId } from "./codex-frame-identity";
import { legacyCodexTurns, settledTurn, usesLegacyTurns, type CodexHistoryThread } from "./codex-thread-history";

// A thread ID survives a native revert. Avoid downloading items when the
// server offers paginated metadata, and use the last row on legacy servers.
export async function verifyCodexResume(
  rpc: AgentRpc, opened: CodexHistoryThread, lastTurnId: string, check: () => void,
) {
  check();
  const threadId = opened.id;
  const unconfirmed = "Codex could not confirm the latest history. Reopen the original conversation before sending.";
  if (usesLegacyTurns(opened)) {
    const turns = await legacyCodexTurns(rpc, opened);
    check();
    const latest = turns.at(-1);
    if (latest?.id !== lastTurnId || !settledTurn(latest)) throw new Error(unconfirmed);
    return;
  }
  if (opened.historyMode !== "paginated") return;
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
      !settledTurn(latest))
    throw new Error(unconfirmed);
}

export function writerConflict(error: unknown, threadId?: string): error is Error {
  if (!(error instanceof Error) || !/already has an active writer/i.test(error.message)) return false;
  if (error instanceof RpcRequestError && error.code !== null && error.code !== -32600) return false;
  const named = /\bthread\s+(\S+)\s+already has an active writer\b/i.exec(error.message)?.[1];
  return named === undefined || named === threadId;
}
export function writerBusy(threadId: string) {
  return new Error(
    `CODEX_THREAD_BUSY: Codex 线程 ${threadId} 被其他客户端占用；请结束对应 Codex 任务或新建对话。没有重复提交本次请求。`,
  );
}

function refused(error: unknown, method: string): error is RpcRequestError {
  return error instanceof RpcRequestError && error.method === method && error.code === -32600;
}

function missingUnsavedThread(error: unknown, binding: ThreadBinding) {
  if (binding.requireSameThread || binding.lastTurnId || binding.pending || !(error instanceof Error)) return false;
  if (error instanceof RpcRequestError && error.code !== null)
    return refused(error, "thread/resume") &&
      error.message.endsWith("no rollout found for thread id " + binding.threadId);
  // Older clients omit error codes. Only accept the complete legacy response.
  return /^thread not found$/i.test(error.message);
}

type Opened = { thread: { id: string; turns?: any[] } };

/** Only a missing unsaved conversation can be rebuilt from visible context. */
export async function resumeCodexThread(
  rpc: AgentRpc,
  params: Record<string, unknown>,
  binding: ThreadBinding,
  signal: AbortSignal,
): Promise<Opened | undefined> {
  const resume = async () => {
    const result = await codexWriterRequest<Opened>(rpc, "thread/resume", params, signal);
    if (result?.thread?.id !== binding.threadId || codexThreadId(result) !== binding.threadId)
      throw new Error("Codex returned a different thread. Reopen the original conversation before sending.");
    return result;
  };
  try {
    return await resume();
  } catch (error) {
    signal.throwIfAborted();
    if (refused(error, "thread/resume") &&
        /\b(?:session|thread)\s+(\S+)\s+is archived\b/i.exec(error.message)?.[1] === binding.threadId) {
      // A saved archive must never fall through to fresh history, even when
      // another client restored it first or the second open fails.
      try {
        const result = await rpc.request("thread/unarchive", { threadId: binding.threadId });
        const restored = codexThreadId(result ?? {});
        if (restored !== undefined && restored !== binding.threadId)
          throw new Error("Codex restored a different thread.");
      } catch (cause) {
        signal.throwIfAborted();
        if (!refused(cause, "thread/unarchive") ||
            !cause.message.endsWith("no archived rollout found for thread id " + binding.threadId))
          throw new Error("Codex could not restore the archive. Reopen the original conversation.", { cause });
      }
      return resume();
    }
    if (missingUnsavedThread(error, binding)) return;
    if (binding.requireSameThread || !writerConflict(error, binding.threadId)) throw error;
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
  params: Record<string, unknown>,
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
        !writerConflict(error, typeof params.threadId === "string" ? params.threadId : undefined)
      )
        throw error;
      beforeRetry?.();
      await delay(100 * 2 ** attempt, undefined, { signal });
    }
  }
}
