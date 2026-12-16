import { claudeEntryId } from "./claude-edit";
import { claudeTranscriptPath } from "./claude-tool-wait";
import { readClaudeTranscriptTailText } from "./claude-transcript-tail-text";

type Row = Record<string, unknown>;
type Block = { messageId: string; index: number };

function record(value: unknown): Row | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Row;
}

function blockIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Only the active branch reaching our exact input is eligible. Never substitute
 * a neighbouring reply if the file is incomplete or has already advanced. */
function resolveBlock(text: string, session: string, input: string, block: Block) {
  const rows = new Map<string, Row>();
  let leaf: string | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const row = record(JSON.parse(line));
    if (!row || row.isSidechain || row.parent_tool_use_id != null) continue;
    const id = claudeEntryId(row.uuid);
    if (!id) {
      if (row.type === "user" || row.type === "assistant") return;
      continue;
    }
    if (rows.has(id)) return;
    rows.set(id, row);
    if (row.type === "assistant" || row.type === "user" || row.type === "attachment" ||
      (row.type === "system" && row.parentUuid)) leaf = id;
  }

  const parts: Row[] = [];
  let lastReply: Row | undefined;
  while (leaf && leaf !== input) {
    const row = rows.get(leaf);
    if (!row || row.sessionId !== session) return;
    rows.delete(leaf);
    const message = record(row.message);
    if (row.type === "user") {
      const data = message?.content;
      if (!Array.isArray(data) || !data.length || !data.every(item => record(item)?.type === "tool_result")) return;
    }
    if (row.type === "assistant") {
      lastReply ??= row;
      if (message?.id === block.messageId) parts.push(row);
    }
    leaf = claudeEntryId(row.parentUuid ?? row.logicalParentUuid);
  }
  const root = rows.get(input);
  if (leaf !== input || root?.type !== "user" || root.sessionId !== session || !lastReply) return;

  // Earlier Claude builds omit apiBlockIndex. Count only blocks of this
  // message, not intervening tool results or other API responses.
  const positions = new Map<number, Row>();
  for (const [ordinal, row] of parts.reverse().entries()) {
    const index = row.apiBlockIndex === undefined ? ordinal : row.apiBlockIndex;
    if (!blockIndex(index) || positions.has(index)) return;
    positions.set(index, row);
  }
  if (positions.get(block.index) === lastReply) return claudeEntryId(lastReply.uuid);
}

export class ClaudeReplyBoundary {
  private messageId: string | undefined;
  private stopped: number | undefined;
  private block: Block | undefined;
  private direct: string | undefined;

  constructor(private readonly session: string) {}

  observeStream(session: unknown, event: Row | undefined) {
    if (session !== this.session) return;
    if (event?.type === "message_start") {
      const id = record(event.message)?.id;
      this.messageId = typeof id === "string" && id.trim() ? id : undefined;
      this.stopped = this.block = undefined;
      this.direct = undefined;
    } else if (event?.type === "content_block_start") {
      this.stopped = this.block = undefined;
      this.direct = undefined;
    } else if (event?.type === "content_block_stop") {
      if (event.index !== this.stopped) this.block = undefined;
      this.stopped = blockIndex(event.index) ? event.index : undefined;
    }
  }

  assistant(frame: Row) {
    this.block = this.direct = undefined;
    if (frame.session_id !== this.session) return;
    this.direct = claudeEntryId(frame.uuid);
    const { messageId, stopped: index } = this;
    if (this.direct || !messageId || index === undefined || record(frame.message)?.id !== messageId) return;
    if (frame.uuid != null && frame.uuid !== `block:${messageId}:${index}`) return;
    if (frame.apiBlockIndex !== undefined && frame.apiBlockIndex !== index) return;
    this.block = { messageId, index };
  }

  async resolve(home: string | undefined, cwd: string | undefined, input: string) {
    if (this.direct || !this.block || !home || !cwd) return this.direct;
    try {
      const path = claudeTranscriptPath(home, cwd, this.session);
      const text = path && await readClaudeTranscriptTailText(path, 2 * 1024 * 1024, true);
      if (text) return resolveBlock(text, this.session, input, this.block);
    } catch {
      // Optional edit checkpoint. A completed turn remains a success.
    }
  }
}
