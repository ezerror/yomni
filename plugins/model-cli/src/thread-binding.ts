import type { ThreadBinding } from "./adapter";
import { readJson, writeJson } from "./atomic-json";

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => typeof value === "string" && value.trim().length > 0;
const optionalText = (value: unknown) => value === undefined || text(value);

function validEdit(value: unknown, protocol: "codex" | "claude") {
  if (value === undefined) return true;
  if (!record(value) || !text(value.prefixHash)) return false;
  const prior = value.retained;
  if (prior === null) return protocol === "codex";
  return record(prior) && text(prior.lastMessageId) && text(prior.historyHash) &&
    optionalText(prior.runId) && (protocol === "codex"
      ? text(prior.lastTurnId)
      : text(prior.threadId) && text(prior.claudeEntryId));
}

function invalidCheckpoint() {
  return new Error("The CLI session checkpoint is damaged. Check the original session or start a new chat.");
}

// Older records may lack hashes and run IDs. Preserve opaque adapter state,
// but never treat an unreadable receipt as permission to start again.
export function assertThreadBinding(value: unknown): asserts value is ThreadBinding {
  if (!record(value) || !text(value.threadId) || !text(value.lastMessageId) ||
      ![value.runId, value.historyHash, value.lastTurnId, value.nativeRoot, value.claudeEntryId].every(optionalText) ||
      (value.requireSameThread !== undefined && value.requireSameThread !== true) ||
      (value.nativeWorkspaceKey !== undefined && (value.requireSameThread !== true ||
        typeof value.nativeWorkspaceKey !== "string" || !/^[a-f0-9]{64}$/.test(value.nativeWorkspaceKey))) ||
      (value.pending !== undefined && typeof value.pending !== "boolean") ||
      (value.pendingTurnId !== undefined && (!value.pending || !text(value.pendingTurnId))) ||
      (value.codexRewind !== undefined && (!value.pending || value.pendingTurnId ||
        !record(value.codexRewind) || !text(value.codexRewind.beforeTurnId))) ||
      !validEdit(value.codexEdit, "codex") || !validEdit(value.claudeEdit, "claude") ||
      (value.codexApproval !== undefined && value.codexApproval !== "on-request" && value.codexApproval !== "never"))
    throw invalidCheckpoint();
}

export async function readThreadBinding(path: string, messageIds?: ReadonlySet<string>) {
  const value = await readJson<unknown>(path, undefined).catch(error => {
    // JSON parse errors may include excerpts from the file.
    if (error instanceof SyntaxError) throw invalidCheckpoint();
    throw error;
  });
  if (value === undefined) return;
  if (messageIds && record(value) && typeof value.lastMessageId === "string" &&
      value.lastMessageId.trim() && !messageIds.has(value.lastMessageId)) return;
  assertThreadBinding(value);
  return value;
}

export async function writeThreadBinding(path: string, binding: ThreadBinding) {
  assertThreadBinding(binding);
  await readThreadBinding(path);
  await writeJson(path, binding);
}
