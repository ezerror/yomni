import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { zstdCompressSync } from "node:zlib";

// Generate files with Orca's own fixture. These are behavior comparisons, not
// its journal implementation or its original Vitest assertions.
export async function replayCodexLineage(root, temp, project) {
  const source = name => import(pathToFileURL(join(root, "src/main", name)).href);
  const { writeCodexHistoryFixture: fixture } = await source(
    "native-chat/agent-session-journal/history-import/codex-history-test-fixture.ts");
  const { recordedCodexRollout } = await source("codex/__fixtures__/codex-rollout-recordings.ts");
  const { readCodexHistory } = await project.import("/src/protocols/codex-history-items.ts");
  const { scanSessionHistory } = await project.import("/src/session-history.ts");
  const { recordMessages, restoreRecordMessages } = await project.import("@yomni/plugin-sdk/conversation-records");
  const signal = new AbortController().signal;
  const parentId = "01a17c7f-6f58-7a73-b87a-a8702ff2da17";
  const mid = "01a17c80-30d1-72f0-b84e-002ddfe6fd47";
  const id = "01a17c81-30d1-72f0-b84e-002ddfe6fd47";
  const cases = [];
  for (const kind of ["active", "archive", "compressed", "compaction", "mid-turn"]) {
    const home = join(temp, kind);
    const store = join(home, ".codex", "sessions");
    const archive = join(home, ".codex", "archived_sessions");
    await mkdir(store, { recursive: true });
    await mkdir(archive);
    if (kind === "mid-turn") {
      const rows = await recordedCodexRollout("b");
      const parent = rows.slice(0, 3).map((row, ordinal) => ({ ...row, ordinal }));
      const prefix = parent.map(row => JSON.stringify(row)).join("\n") + "\n";
      const thread = rows[0].payload.id;
      await writeFile(join(store, "rollout-2026-11-06T12-42-13-" + thread + ".jsonl"), prefix);
      const child = join(store, "rollout-2026-11-06T12-43-12-" + id + ".jsonl");
      await writeFile(child, [
        { ...rows[0], payload: { ...rows[0].payload, id, history_base: {
          thread_id: thread, end_ordinal_exclusive: 3, end_byte_offset: Buffer.byteLength(prefix),
        } } },
        { ...rows[20], payload: { type: "turn_aborted", turn_id: rows[1].payload.turn_id, reason: "interrupted" } },
        { ...rows[21], payload: { ...rows[21].payload, thread_id: id } },
      ].map((row, index) => JSON.stringify({ ...row, ordinal: index + 3 })).join("\n") + "\n");
      const messages = (await readCodexHistory(child, id, signal)).get(rows[1].payload.turn_id);
      const opener = messages?.find(m => m.role === "user");
      assert(opener);
      assert.equal(messages.find(m => m.runInterruption)?.runInterruption.startMessageId, opener.id);
      assert.equal(messages.find(m => m.role === "tool")?.commandOutcome?.exitCode, -1);
    } else {
      const compacted = kind === "compaction";
      const parent = await fixture(store, parentId, ["sky"], undefined, compacted ? parentId : mid);
      if (compacted) {
        const line = JSON.stringify({
          timestamp: "2026-10-27T00:00:00.000Z",
          ordinal: parent.position.end_ordinal_exclusive,
          type: "compacted",
          payload: { message: "summary", replacement_history: [
            { type: "message", role: "user", content: [{ type: "input_text", text: "a".repeat(16 * 1024 * 1024) }] },
          ] },
        }) + "\n";
        await appendFile(parent.filePath, line);
        parent.position.end_byte_offset += Buffer.byteLength(line);
        parent.position.end_ordinal_exclusive++;
      }
      const base = compacted ? parent : await fixture(store, mid, ["leaves"], parent.position);
      const child = await fixture(store, id, ["ice"], base.position);
      await appendFile(parent.filePath, parent.records.slice(1).map((row, i) =>
        JSON.stringify({ ...row, ordinal: parent.position.end_ordinal_exclusive + i })).join("\n") + "\n");
      const archived = join(archive, basename(parent.filePath));
      if (kind === "archive") await rename(parent.filePath, archived);
      if (kind === "compressed" || compacted) {
        await writeFile(archived + ".zst", zstdCompressSync(await readFile(parent.filePath)));
        await unlink(parent.filePath);
      }
      const turns = await readCodexHistory(child.filePath, id, signal);
      const messages = restoreRecordMessages(recordMessages([...turns.values()].flat()));
      const expected = ["sky", ...(compacted ? [] : ["leaves"]), "ice"].flatMap(t => [t, t + " answer"]);
      assert.deepEqual(messages.map(m => m.content), expected, kind);
      assert.equal(new Set(messages.map(m => m.id)).size, expected.length);
      const result = await scanSessionHistory(signal, home, {}, new Set(["codex"]));
      assert.equal(result.partial, false);
      assert.deepEqual(result.records.find(r => r.id === id)?.messages.map(m => m.text), expected);
    }
    cases.push(kind);
  }
  return cases;
}
