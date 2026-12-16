import { isDeepStrictEqual } from "node:util";
import type { CodexHistoryTurn } from "./codex-history-items";
import { codexThreadId } from "./codex-frame-identity";

interface HistoryReader {
  request<T>(method: string, params: object, timeoutMs?: number): Promise<T>;
}
export interface CodexHistoryThread {
  id: string;
  historyMode?: string;
  status?: { type: string };
  turns?: CodexHistoryTurn[];
}

function incomplete() {
  return new Error("The Codex conversation history is incomplete. Reopen the original thread before continuing.");
}

export function checkHistoryThread(result: { thread?: CodexHistoryThread }, id: string) {
  if (result?.thread?.id !== id || codexThreadId(result) !== id) throw incomplete();
}

function validId(id: unknown) {
  return typeof id === "string" && id.trim().length > 0;
}

// Legacy turns run oldest first. Older servers without a mode may still
// include the list, even with excludeTurns. An empty unversioned array alone
// does not establish that the server understands legacy reads.
export function usesLegacyTurns(thread: CodexHistoryThread) {
  return thread.historyMode === "legacy" || (thread.historyMode == null &&
    thread.turns !== undefined && (!Array.isArray(thread.turns) || thread.turns.length > 0));
}

export async function legacyCodexTurns(
  rpc: HistoryReader, thread: CodexHistoryThread, allowActive = false,
) {
  if (thread.turns === undefined || (Array.isArray(thread.turns) && !thread.turns.length)) {
    const result = await rpc.request<{ thread: CodexHistoryThread }>(
      "thread/read", { threadId: thread.id, includeTurns: true }, 5000,
    );
    checkHistoryThread(result, thread.id);
    thread = result.thread;
  }
  if (thread.status?.type === "active" && !allowActive)
    throw new Error("Codex is busy. Finish the active turn before continuing.");
  if (!Array.isArray(thread.turns) || thread.historyMode === "paginated") throw incomplete();
  const seen = new Set<string>();
  for (const [index, turn] of thread.turns.entries()) {
    if (!validId(turn?.id) || seen.has(turn.id) ||
        (turn.status === "inProgress" && index !== thread.turns.length - 1)) throw incomplete();
    seen.add(turn.id);
  }
  return thread.turns;
}

export function settledTurn(turn?: { status?: string }) {
  return turn?.status === "completed" || turn?.status === "interrupted" || turn?.status === "failed";
}

type TurnPage = { threadId?: string; data: CodexHistoryTurn[]; nextCursor?: string | null };

export async function terminalTurnPage(
  rpc: HistoryReader, thread: CodexHistoryThread, limit: number, cursor?: string, stopping = false,
): Promise<TurnPage> {
  if (usesLegacyTurns(thread)) {
    const turns = await legacyCodexTurns(rpc, thread, stopping);
    return { data: (stopping ? turns.slice(-1) : turns.slice()).reverse() };
  }
  const page = await rpc.request<TurnPage>("thread/turns/list", {
    threadId: thread.id, sortDirection: "desc", itemsView: "full", limit, ...(cursor ? { cursor } : {}),
  });
  const target = codexThreadId(page ?? {});
  if ((target !== undefined && target !== thread.id) || !Array.isArray(page?.data) ||
      page.data.some(turn => !validId(turn?.id)) ||
      (stopping && page.data.slice(1).some(turn => !settledTurn(turn))) ||
      (page.nextCursor != null && (!validId(page.nextCursor) || !page.data.length))) throw incomplete();
  return page;
}

// A page boundary can repeat the same row. Never combine conflicting
// versions of a turn into a history that did not exist on the server.
export function retainTerminalTurn(seen: Map<string, CodexHistoryTurn>, turn: CodexHistoryTurn) {
  if (!settledTurn(turn) || !Array.isArray(turn.items)) throw incomplete();
  const previous = seen.get(turn.id);
  if (previous && !isDeepStrictEqual(previous, turn)) throw incomplete();
  seen.set(turn.id, turn);
  return !previous;
}
