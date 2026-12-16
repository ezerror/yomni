import { readClaudeTranscriptTailText } from "./claude-transcript-tail-text";

interface Check {
  transcriptPath: string;
  stillWanted(): boolean;
  quietMs: number;
  now?: number;
  toolIds?: readonly string[];
}

/** Only the last recorded request can explain the current wait. A new prompt,
 * compaction or unrecorded reply invalidates the previous tool batch. */
export function claudeToolReturnWithoutRequest(text: string, expected?: readonly string[]): number | null {
  if (!text.endsWith("\n")) return null;
  let recorded = false;
  let reply: string | undefined;
  let returned: number | null = null;
  const waiting = new Set<string>();
  const completed = new Set<string>();
  for (const [i, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      if (i === 0) continue; // The byte window can split the first record.
      return null;
    }
    if (typeof row?.type !== "string") return null;
    if (row.isSidechain === true) continue;
    if (row.type === "api-request") {
      recorded = true;
      reply = undefined;
      returned = null;
      waiting.clear();
      completed.clear();
      continue;
    }
    if (!["user", "assistant", "system"].includes(row.type)) continue;
    returned = null;
    const blocks = row.message?.content;
    if (row.type === "assistant" && recorded && row.message?.stop_reason === "tool_use" &&
        typeof row.message.id === "string" && row.message.id && (!reply || reply === row.message.id) &&
        Array.isArray(blocks) && !completed.size) {
      reply = row.message.id;
      for (const block of blocks) {
        if (block?.type !== "tool_use") continue;
        if (typeof block.id !== "string" || !block.id) return null;
        waiting.add(block.id);
      }
      continue;
    }
    if (row.type !== "user" || !reply || !Array.isArray(blocks) || !blocks.length ||
        blocks.some(block => block?.type !== "tool_result" || !waiting.has(block.tool_use_id))) {
      reply = undefined;
      recorded = false;
      continue;
    }
    for (const block of blocks) {
      if (!waiting.delete(block.tool_use_id)) return null;
      completed.add(block.tool_use_id);
    }
    if (waiting.size || typeof row.timestamp !== "string") continue;
    const at = Date.parse(row.timestamp);
    if (Number.isFinite(at)) returned = at;
  }
  return expected?.some(id => !completed.has(id)) ? null : returned;
}

let queue = Promise.resolve();
let reading = false;

/** Budget includes queue time. A hung filesystem read keeps its single slot
 * until it actually finishes, even after the caller stops waiting. */
export function readClaudeToolReturnWithoutRequest(check: Check): Promise<number | null> {
  const now = check.now ?? Date.now();
  const deadline = Date.now() + 5_000;
  let timeout: ReturnType<typeof setTimeout>;
  const expired = new Promise<null>(resolve => { timeout = setTimeout(() => resolve(null), 5_000); });
  const inspect = queue.then(async () => {
    if (reading || Date.now() >= deadline || !check.stillWanted()) return null;
    reading = true;
    try {
      const text = await readClaudeTranscriptTailText(check.transcriptPath, 512 * 1024, true,
        () => Date.now() < deadline && check.stillWanted());
      if (!text || Date.now() >= deadline || !check.stillWanted()) return null;
      const at = claudeToolReturnWithoutRequest(text, check.toolIds);
      return at !== null && now - at >= check.quietMs ? at : null;
    } finally {
      reading = false;
    }
  });
  const result = Promise.race([inspect, expired]).catch(() => null).finally(() => clearTimeout(timeout));
  queue = result.then(() => {});
  return result;
}
