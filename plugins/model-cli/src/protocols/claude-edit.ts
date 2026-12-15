import type { ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../adapter";
import { harnessTurnInput, replacesLastInput } from "./session-input";

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function claudeEntryId(value: unknown) {
  return typeof value === "string" && uuid.test(value) ? value : undefined;
}

export function claudeEditBase(
  request: ModelRequest, input: ReturnType<typeof harnessTurnInput>,
): ThreadBinding["claudeEdit"] {
  const { binding, prefixHash } = input;
  const latest = request.messages.at(-1);
  if (latest?.role !== "user" || latest.delegationReport || !binding?.historyHash ||
      binding.requireSameThread || !binding.claudeEntryId || !uuid.test(binding.threadId)) return;
  const { threadId, claudeEntryId, lastMessageId, historyHash, runId } = binding;
  return { prefixHash, retained: {
    threadId, claudeEntryId, lastMessageId, historyHash, ...(runId ? { runId } : {}),
  } };
}

export function claudeReplacement(request: ModelRequest, stored: ThreadBinding, budget?: number) {
  const base = stored.claudeEdit;
  if (!base?.retained || stored.pending || stored.requireSameThread ||
      !replacesLastInput(request, stored)) return;
  const { threadId, claudeEntryId: entryId, lastMessageId, historyHash, runId } = base.retained;
  if (!claudeEntryId(entryId) || !uuid.test(threadId) || !historyHash || !lastMessageId) return;
  const prior = { threadId, claudeEntryId: entryId, lastMessageId, historyHash, ...(runId ? { runId } : {}) };
  const input = harnessTurnInput(request, prior, budget);
  // Both the saved native checkpoint and the entire visible prefix (including
  // any intervening host replies) must still describe the same conversation.
  if (input.binding && input.prefixHash === base.prefixHash) return { input, threadId, entryId };
}
