import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ChatMessage, SessionId } from "@yomni/contracts";
import { conversationOwner } from "../../../tools/test-fixtures/conversation-owner";
import { codexTurnMessages, readCodexHistory } from "../src/protocols/codex-history-items";

// The parity runner supplies a pinned checkout. Ordinary offline plugin
// tests do not require the reference project or read anyone's CLI home.
const directory = process.env.YOMNI_ORCA_CODEX_RECORDINGS;
const recorded = it.skipIf(!directory);
async function source(name: string) {
  const version = name === "r24" ? "0.166.0" : "0.162.1";
  const path = join(directory!, "codex-rollout-" + name + "-" + version + ".jsonl");
  const rows = (await readFile(path, "utf8")).trimEnd().split("\n").map(row => JSON.parse(row));
  return { path, rows, thread: rows[0].payload.id as string };
}

async function reopen(messages: readonly ChatMessage[]) {
  const sessionId = randomUUID() as SessionId;
  const now = new Date().toISOString();
  const original = await conversationOwner({ seed: [{
    id: sessionId, createdAt: now, updatedAt: now, title: "Replay", messages,
  }] });
  const before = (await original.conversations.get(sessionId))!.messages;
  const resumed = await original.reopen();
  const after = (await resumed.conversations.get(sessionId))!.messages;
  expect(after).toEqual(before);
  expect(JSON.parse(JSON.stringify(after))).toEqual(JSON.parse(JSON.stringify(messages)));
  return after;
}

recorded.each([
  ["a", 4, 1, 1, 21244], ["b", 3, 1, 2, 11362], ["r24", 1, 0, 1, 7678],
] as const)("reopens recorded Codex %s after closing the conversation store", async (name, total, failed, stopped, duration) => {
  const { path, thread } = await source(name);
  const turns = await readCodexHistory(path, thread, new AbortController().signal);
  const saved = await reopen([...turns.values()].flat());
  const results = saved.filter(m => m.role === "tool");
  const calls = saved.flatMap(m => m.toolCalls ?? []);
  expect(calls).toHaveLength(total);
  expect(results).toHaveLength(total);
  expect(results.filter(m => m.outcome === "failed")).toHaveLength(failed);
  expect(results.filter(m => m.outcome === "cancelled")).toHaveLength(stopped);
  for (const result of results) {
    expect(calls.filter(c => c.id === result.toolCallId)).toHaveLength(1);
    if (result.outcome === "cancelled") {
      expect(result.commandOutcome).toBeUndefined();
      expect(result.content).toBe("");
    }
    if (result.outcome === "failed")
      expect(result.commandOutcome).toEqual({ exitCode: 7, durationMs: name === "a" ? 0 : 11872 });
  }
  expect(saved.some(m => m.turnDurationMs === duration)).toBe(true);
  const marker = saved.findLast(m => m.runInterruption)?.runInterruption;
  expect(marker?.status).toBe("interrupted");
  if (name === "r24") {
    expect(saved.some(m => m.role === "user")).toBe(false);
    expect(marker?.startMessageId).toBe(saved[0]?.id);
    expect(saved[0]?.toolCalls).toHaveLength(1);
  }
  if (name === "b") {
    expect(turns.get("01a1b0e1-897d-73e0-b910-5b854abbfcb7")).toContainEqual(
      expect.objectContaining({ toolCallId: "codex:exec-b421ed59-e65b-4311-acc8-685624133938", outcome: "cancelled" }));
  }
});

recorded("reopens both recorded Codex patch revisions and the parsed read result", async () => {
  const { path, thread } = await source("c");
  const turns = await readCodexHistory(path, thread, new AbortController().signal);
  const saved = await reopen([...turns.values()].flat());
  const calls = saved.flatMap(m => m.toolCalls ?? []);
  expect(calls).toHaveLength(3);
  for (const [index, diff] of ["before\n", "@@ -1 +1 @@\n-before\n+after\n"].entries())
    expect(calls[index]).toMatchObject({ name: "cli.fileChange", input: { changes: [{ diff }] } });
  const file = "codex-exec-import-sample.txt";
  expect(calls[2]).toMatchObject({
    input: { displayCommand: "cat " + file },
    cliActivity: {kind: "file-read", path: expect.stringMatching(/\/run\/workspace\/codex-exec-import-sample\.txt$/)},
  });
  expect(saved.find(m => m.toolCallId === calls[2]!.id)).toMatchObject({ outcome: "completed", content: "after\n" });
});

recorded("ignores stale completion and abort replays across a hundred interleaved command snapshots", async () => {
  const { thread, rows } = await source("b");
  const fixture = await conversationOwner();
  const path = join(fixture.root, "replay.jsonl");
  const prior = rows[1].payload.turn_id;
  const latest = rows[13].payload.turn_id;
  const background = rows[12];
  const churn = Array.from({ length: 100 }, (_, n) => ({
    ...background, payload: { ...background.payload, item: { ...background.payload.item, id: "replayed-" + n } },
  }));
  const stale = { ...rows[7], payload: { ...rows[7].payload, type: "turn_aborted", reason: "interrupted" } };
  const events = [...rows, ...churn, rows[8], rows[1], rows[11], stale, rows[7]];
  await writeFile(path, events.map((row, ordinal) => JSON.stringify({ ...row, ordinal })).join("\n") + "\n");
  const turns = await readCodexHistory(path, thread, new AbortController().signal);
  expect([...turns].filter(([, messages]) => messages.length).map(([id]) => id))
    .toEqual([prior, rows[8].payload.turn_id, latest]);
  expect(turns.get(prior)?.some(m => m.runInterruption)).toBe(false);
  expect(turns.get(latest)?.filter(m => m.runInterruption)).toHaveLength(1);
  const saved = await reopen([...turns.values()].flat());
  expect(saved.filter(m => m.role === "tool")).toHaveLength(103);
  expect(saved.filter(m => m.runInterruption)).toHaveLength(1);
});

recorded("reopens a fork at the inherited user message without adopting its parent's stop evidence", async () => {
  const {thread,rows} = await source("b");
  const fixture = await conversationOwner();
  const store = join(fixture.root, ".codex", "sessions");
  await mkdir(store, { recursive: true });
  const prefix = rows.slice(0, 3).map((row, ordinal) => JSON.stringify({ ...row, ordinal })).join("\n") + "\n";
  await writeFile(join(store, "rollout-2026-11-06T12-42-13-" + thread + ".jsonl"), prefix);
  const id = randomUUID();
  const child = join(store, "rollout-2026-11-06T12-43-12-" + id + ".jsonl");
  const turnId = rows[1].payload.turn_id;
  const segment = [
    { ...rows[0], payload: { ...rows[0].payload, id, history_base: {
      thread_id: thread, end_ordinal_exclusive: 3, end_byte_offset: Buffer.byteLength(prefix),
    } } },
    { ...rows[20], payload: { type: "turn_aborted", turn_id: turnId, root_turn_id: turnId,
      started_at: 1793968933, reason: "interrupted" } },
    { ...rows[21], payload: { ...rows[21].payload, thread_id: id } },
  ];
  await writeFile(child, segment.map((row,i) => JSON.stringify({ ...row, ordinal:i + 3 })).join("\n") + "\n");
  const turns = await readCodexHistory(child, id, new AbortController().signal);
  expect([...turns.keys()]).toEqual([turnId]);
  const saved = await reopen(turns.get(turnId)!);
  const users = saved.filter(m => m.role === "user");
  expect(users).toHaveLength(1);
  expect(saved.find(m => m.runInterruption)?.runInterruption).toEqual({ status: "interrupted", startMessageId: users[0]!.id });
  expect(saved.find(m => m.role === "tool")).toMatchObject({ outcome: "failed", commandOutcome: { exitCode: -1 } });
});

it.each(["/w/a\tb.txt", "/w/a\nb.txt", " /w/a.txt", "/w/a.txt "])(
  "does not infer a patch header from an ambiguous recorded filename %#", async path => {
    const raw = "@@ -1 +1 @@\n-A\n+B\n\n@@ -1 +1 @@\n-C\n+D\n";
    const paths = [path, "/w/b.txt"];
    const messages = codexTurnMessages({ id: "turn", status: "completed", items: [{
      type: "fileChange", id: "files", status: "completed", arguments: { paths }, aggregatedOutput: raw,
    }] });
    const [call, result] = await reopen(messages);
    expect(call?.toolCalls?.[0]?.input).toEqual({ paths });
    expect(result).toMatchObject({ toolCallId: "codex:files", content: raw, outcome: "completed" });
  },
);

it("keeps the stable full-output handle for a clipped multi-file raw patch after reopening", async () => {
  const raw = "--- /w/a.txt\n+++ /w/a.txt\n@@ -0,0 +1,70000 @@\n" + "+中文🛠️xx\n".repeat(70000) +
    "\n--- /w/b.txt\n+++ /w/b.txt\n@@ -1 +1 @@\n-B\n+C\n";
  const messages = codexTurnMessages({ id: "turn", status: "completed", items: [{
    type: "fileChange", id: "files", status: "completed",
    arguments: { paths: ["/w/a.txt", "/w/b.txt"] }, aggregatedOutput: raw,
  }] });
  const id = randomUUID() as SessionId;
  const now = new Date().toISOString();
  const first = await conversationOwner({ seed: [{ id, title: "Change", messages, createdAt: now, updatedAt: now }] });
  const second = await first.reopen();
  const preview = (await second.conversations.getForDisplay(id))!.messages;
  expect(preview).toHaveLength(2);
  expect(preview[0]!.toolCalls?.[0]?.input).not.toHaveProperty("changes");
  const result = preview[1]!;
  expect(result.content).toBe(raw.slice(0, 4096));
  expect(result.toolOutputLength).toBe(raw.length);
  expect(result.id).toBe(messages[1]!.id);
  const scoped = second.conversations.withScope({ sessionId: id });
  let offset: number | null = 0;
  const pages: string[] = [];
  do {
    const page = await scoped.readToolOutput(id, result.id, offset);
    expect(page).not.toBeNull();
    expect(page!.text.length).toBeGreaterThan(0);
    expect(page!.text.length).toBeLessThanOrEqual(64 * 1024);
    expect(page!.text.at(-1)).not.toMatch(/[\uD800-\uDBFF]/);
    pages.push(page!.text);
    if (page!.nextOffset !== null) expect(page!.nextOffset).toBe(offset + page!.text.length);
    offset = page!.nextOffset;
  } while (offset !== null);
  expect(pages.length).toBeGreaterThan(8);
  expect(pages.join("") === raw).toBe(true);
});
