import type { ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../adapter";
import type { AgentRpc } from "../transport/stdio-rpc";
import { harnessTurnInput, replacesLastInput } from "./session-input";

interface CodexTurnPage {
  data?: readonly {
    id?: string;
    status?: string;
    items?: readonly {
      type?: string;
      content?: readonly { type?: string; text?: string }[];
    }[];
  }[];
  nextCursor?: string | null;
}

export async function recoverCodexInterruption(
  rpc: AgentRpc,
  request: ModelRequest,
  stored: ThreadBinding,
  historyInputBudget?: number,
) {
  if (!stored.historyHash) return;
  const { pending: _pending, pendingTurnId, ...previous } = stored;
  const input = harnessTurnInput(request, previous, historyInputBudget);
  const edited = !!pendingTurnId && !stored.requireSameThread && replacesLastInput(request, stored);
  if (input.binding !== previous && !edited) return;

  const page = await rpc
    .request<CodexTurnPage>(
      "thread/turns/list",
      {
        threadId: stored.threadId,
        limit: pendingTurnId ? 1 : 2,
        sortDirection: "desc",
        itemsView: pendingTurnId ? "notLoaded" : "full",
      },
      5_000,
    )
    .catch(() => undefined);
  request.signal.throwIfAborted();
  if (!Array.isArray(page?.data)) return;
  const [latest, anchor]: NonNullable<CodexTurnPage["data"]> = page.data;
  if (
    typeof latest?.id !== "string" ||
    !latest.id ||
    latest.status !== "interrupted"
  ) return;

  if (pendingTurnId) {
    if (latest.id !== pendingTurnId) return;
    // The stopped prompt is still in the native thread. Only use the retained
    // Yomni transcript in a fresh thread, never resume or mutate the old one.
    if (edited) return input;
  } else {
    // Older bindings lack the acknowledged ID. Require the expected position
    // in this thread and the exact submitted text before adopting the turn.
    const anchored = stored.lastTurnId
      ? anchor?.id === stored.lastTurnId && latest.id !== stored.lastTurnId
      : !anchor && page.nextCursor === null;
    if (!anchored) return;
    if (!Array.isArray(latest.items)) return;
    const users = latest.items.filter((item) => item?.type === "userMessage");
    const content = users[0]?.content;
    const submitted = request.messages.find(
      (message) => message.id === stored.lastMessageId,
    );
    if (
      users.length !== 1 ||
      !Array.isArray(content) ||
      content.length !== 1 ||
      content[0]?.type !== "text" ||
      submitted?.role !== "user" ||
      !submitted.content ||
      content[0].text !== submitted.content
    ) return;
  }

  const binding = { ...previous, lastTurnId: latest.id };
  return { ...input, binding };
}
