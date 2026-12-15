import type { ModelRequest } from "@yomni/contracts";
import type { RuntimePorts, ThreadBinding } from "../adapter";
import type { AgentRpc } from "../transport/stdio-rpc";
import { harnessTurnInput, replacesLastInput } from "./session-input";

type Input = ReturnType<typeof harnessTurnInput>;
type EditBase = NonNullable<ThreadBinding["codexEdit"]>;
type Tail = { id: string; status: string };
interface Page {
  data: Tail[];
  nextCursor: string | null;
}

function uncertain() {
  return new Error("Codex could not confirm the edited history. Reopen the conversation and check the last turn before retrying.");
}

/** Save one predecessor, never recursively embed earlier checkpoints. */
export function codexEditBase(input: Input, threadId: string): EditBase | undefined {
  const prior = input.binding;
  const latest = input.messages.at(-1);
  if (latest?.role !== "user" || latest.contextMode === "compiled" || latest.delegationReport) return;
  if (!prior) return { prefixHash: input.prefixHash, retained: null };
  if (prior.threadId !== threadId || prior.requireSameThread || !prior.lastTurnId || !prior.historyHash)
    return;
  return {
    prefixHash: input.prefixHash,
    retained: {
      lastTurnId: prior.lastTurnId,
      lastMessageId: prior.lastMessageId,
      historyHash: prior.historyHash,
      ...(prior.runId ? { runId: prior.runId } : {}),
    },
  };
}

export function codexReplacement(request: ModelRequest, stored: ThreadBinding, budget?: number) {
  const base = stored.codexEdit;
  if (stored.codexRewind && (!stored.pending || stored.pendingTurnId)) throw uncertain();
  const target = stored.codexRewind?.beforeTurnId ??
    (stored.pending ? stored.pendingTurnId : stored.lastTurnId);
  if (!base || !target || !stored.historyHash || stored.requireSameThread ||
      request.messages.at(-1)?.contextMode === "compiled" || !replacesLastInput(request, stored)) {
    if (stored.codexRewind) throw uncertain();
    return;
  }
  const prior = base.retained === null ? undefined : { threadId: stored.threadId, ...base.retained };
  const input = harnessTurnInput(request, prior, budget);
  if (input.prefixHash !== base.prefixHash || input.binding !== prior ||
      (base.retained !== null && (!prior?.lastTurnId || !prior.historyHash || prior.lastTurnId === target)))
    throw uncertain();
  return { stored, target, kept: prior?.lastTurnId ?? null, input };
}

type Edit = NonNullable<ReturnType<typeof codexReplacement>>;

// An edit is a last-input replacement. Never scan past a newer turn to reach
// the target: thread/revert would discard every native turn after it as well.
async function readTail(rpc: AgentRpc, id: string, check: () => void, limit: 1 | 2) {
  check();
  const metadata = await rpc.request<{
    thread?: { id: string; status?: { type: string }; historyMode?: string };
  }>("thread/read", { threadId: id, includeTurns: false }, 5000);
  check();
  if (metadata?.thread?.id !== id || metadata.thread.historyMode !== "paginated") throw uncertain();
  if (metadata.thread.status?.type !== "idle")
    throw new Error("Codex is busy. Finish the active turn before editing this message.");
  const turns: Tail[] = [];
  let cursor: string | null = null;
  do {
    const page: Page = await rpc.request<Page>("thread/turns/list", {
      threadId: id, cursor, sortDirection: "desc", limit: limit - turns.length, itemsView: "notLoaded",
    }, 5000);
    check();
    if (!Array.isArray(page?.data) || page.data.length > limit - turns.length ||
        (cursor !== null && !page.data.length) ||
        (page.nextCursor !== null && (typeof page.nextCursor !== "string" ||
          !page.nextCursor || page.nextCursor === cursor || !page.data.length))) throw uncertain();
    for (const turn of page.data) {
      if (typeof turn?.id !== "string" || !turn.id || turns.some(item => item.id === turn.id) ||
          (turn.status !== "completed" && turn.status !== "interrupted")) throw uncertain();
      turns.push(turn);
    }
    cursor = page.nextCursor;
  } while (cursor && turns.length < limit);
  return turns;
}

export async function verifyCodexRetained(rpc: AgentRpc, edit: Edit, check: () => void) {
  const [latest] = await readTail(rpc, edit.stored.threadId, check, 1);
  if ((latest?.id ?? null) !== edit.kept) throw uncertain();
}

/** The write-ahead record survives a lost response, cancellation or restart.
 * Only a verified retained head (empty for a first edit) permits delivery. */
export async function rewindCodexEdit(
  rpc: AgentRpc, ports: RuntimePorts, request: ModelRequest, edit: Edit, check: () => void,
): Promise<ThreadBinding> {
  const { stored, target, kept } = edit;
  const { threadId } = stored;
  if (stored.codexRewind) {
    await verifyCodexRetained(rpc, edit, check);
    return stored;
  }
  const verifyTarget = async () => {
    const [latest, anchor] = await readTail(rpc, threadId, check, 2);
    if (latest?.id !== target || latest.status !== (stored.pending ? "interrupted" : "completed") ||
        (anchor?.id ?? null) !== kept) throw uncertain();
  };
  await verifyTarget();

  const { pendingTurnId: _pendingTurnId, ...original } = stored;
  const intent: ThreadBinding = { ...original, pending: true, codexRewind: { beforeTurnId: target } };
  check();
  await ports.save(request.sessionId, intent);
  try {
    // A save can be slow. Another writer may have advanced the head meanwhile.
    await verifyTarget();
    check();
  } catch (error) {
    await ports.restoreUnsent?.(request.sessionId, intent, stored);
    throw error;
  }
  let result;
  try {
    result = await rpc.request<{ thread?: { id: string } }>(
      "thread/revert", { threadId, beforeTurnId: target }, 10000,
    );
  } catch {
    // No second revert. If the process is gone this check fails closed, and
    // the next explicit edit will reconcile against the durable record.
    await verifyCodexRetained(rpc, edit, check);
    return intent;
  }
  if (result?.thread?.id !== threadId) throw uncertain();
  await verifyCodexRetained(rpc, edit, check);
  return intent;
}
