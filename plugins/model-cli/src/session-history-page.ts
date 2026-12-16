import { randomUUID } from "node:crypto";
import type {
  AgentSessionHistoryDetails,
  AgentSessionHistoryMessage,
} from "@yomni/contracts/model-cli";
import type { HistoryRecord } from "./session-history";
import { clipHistoryText } from "./session-history-text";

export type MessageCursor = { version: string } & (
  | { before: number }
  | { after: number }
);
export type MessageWindow = {
  start: number;
  end: number;
  total: number;
  version: string;
};
type Excerpt = AgentSessionHistoryMessage & { shortened?: true };
export type HistoryDetails = Omit<AgentSessionHistoryDetails, "messages"> & {
  messages: readonly Excerpt[];
  window: MessageWindow;
  firstPromptShortened?: true;
};

// A panel may show parent and child transcripts at the same time. Keep a
// separate byte budget for each message array, including JSON escaping.
const messageBudget = 512 * 1024;
const versions = new WeakMap<HistoryRecord, string>();
function versionOf(record: HistoryRecord) {
  let version = versions.get(record);
  if (!version) {
    version = randomUUID();
    versions.set(record, version);
  }
  return version;
}

// Reuse a validated older position only within an append-only sequence.
// A fresh copy request still needs the exact record version. Neither map
// retains the prior transcript or trusts a version supplied by a new caller.
const sequences = new WeakMap<HistoryRecord, string>();
const olderPositions = new WeakMap<MessageCursor, string>();
const sequence = (record: HistoryRecord) => sequences.get(record) ?? versionOf(record);

export function linkHistoryAppend(previous: HistoryRecord, next: HistoryRecord) {
  if (previous.entry.key === next.entry.key &&
      next.messages.length > previous.messages.length &&
      previous.messages.every((m, i) => {
        const after = next.messages[i]!;
        return m.text === after.text && m.role === after.role;
      })) sequences.set(next, sequence(previous));
}

function shorten(message: AgentSessionHistoryMessage): Excerpt {
  const prefix = (n: number): Excerpt => ({
    role: message.role,
    text: clipHistoryText(message.text, n)!,
    shortened: true,
  });
  let low = 0,
    high = Math.min(messageBudget, message.text.length);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(JSON.stringify(prefix(mid))) + 2 <= messageBudget)
      low = mid;
    else high = mid - 1;
  }
  return prefix(low);
}

export function historyMessagePage(
  record: HistoryRecord,
  cursor?: MessageCursor,
) {
  const version = versionOf(record);
  const total = record.messages.length;
  // A rescan can replace a file without changing its native session ID.
  // Restart at the current tail rather than splicing different generations.
  const requested = cursor && (cursor.version === version ||
    olderPositions.get(cursor) === sequence(record)) ? cursor : undefined;
  const forward = !!requested && "after" in requested;
  const boundary = requested
    ? "after" in requested
      ? requested.after
      : requested.before
    : total;
  if (!Number.isSafeInteger(boundary) || boundary < 0 || boundary > total)
    throw new Error("Invalid transcript position");
  const messages: Excerpt[] = [];
  let used = 2;
  for (
    let index = forward ? boundary : boundary - 1;
    index >= 0 && index < total && messages.length < 8;
    index += forward ? 1 : -1
  ) {
    const { role, text } = record.messages[index]!;
    const size =
      text.length > messageBudget
        ? Infinity
        : Buffer.byteLength(JSON.stringify({ role, text }));
    used += size + Number(messages.length > 0);
    if (used > messageBudget) {
      if (!messages.length) messages.push(shorten({ role, text }));
      break;
    }
    messages.push({ role, text });
  }
  if (!forward) messages.reverse();
  const start = forward ? boundary : boundary - messages.length;
  const window: MessageWindow = {
    start,
    end: start + messages.length,
    total,
    version,
  };
  if (requested && window.end < total)
    olderPositions.set(requested, sequence(record));
  const original = record.messages.find(
    (message) => message.role === "user",
  )?.text;
  const firstPrompt = clipHistoryText(original, 6_000);
  return {
    window,
    messages,
    ...(firstPrompt ? { firstPrompt } : {}),
    ...(original && original !== firstPrompt
      ? { firstPromptShortened: true as const }
      : {}),
  };
}

// Only an explicit copy requests original text. Never join chunks from two
// records, even if a refresh reused the same key and timestamp.
export function originalPromptChunk(
  record: HistoryRecord,
  version: string,
  offset: number,
) {
  const text = record.messages.find((message) => message.role === "user")?.text;
  if (
    versionOf(record) !== version ||
    !text ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= text.length
  )
    throw new Error("Prompt is no longer available");
  let end = Math.min(text.length, offset + 64 * 1024);
  if (
    end < text.length &&
    /[\uD800-\uDBFF]/.test(text[end - 1]!) &&
    /[\uDC00-\uDFFF]/.test(text[end]!)
  )
    end--;
  return { version, offset, text: text.slice(offset, end), total: text.length };
}
