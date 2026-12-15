import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { codexTurnMessages, readCodexHistory } from "../src/protocols/codex-history-items";

const event = (ms: number, type: string, fields: object = {}) => ({
  type: "event_msg", timestamp: new Date(ms).toISOString(), payload: { type, turn_id: "one", ...fields },
});
const start = event(100, "task_started");
const abort = event(200, "turn_aborted", { reason: "interrupted" });
const next = event(201, "task_started", { turn_id: "two" });
const closed = (item: object = {}, fields: object = {}) => event(220, "item_completed", {
  started_at_ms: 110, completed_at_ms: 220,
  item: { type: "CommandExecution", id: "job", command: ["cmd"], source: "unified_exec_startup",
    process_id: "p1", status: "failed", exit_code: -1, duration: { secs: 0, nanos: 110_000_000 },
    aggregated_output: "old output", ...item },
  ...fields,
});
async function tool(rows: object[]) {
  const dir = await mkdtemp(join(tmpdir(), "codex-termination-"));
  try {
    const file = join(dir, "rollout.jsonl");
    await writeFile(file, [{ type: "session_meta", payload: { id: "sample" } }, ...rows]
      .map(row => JSON.stringify(row)).join("\n"));
    const turns = await readCodexHistory(file, "sample", new AbortController().signal);
    return turns.get("one")?.find(m => m.role === "tool");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it.each([
  ["during stop", [start, abort, closed()]],
  ["replayed after the next start", [start, abort, closed(), next, closed()]],
  ["background job from an earlier turn", [start, event(130, "task_complete"), next,
    event(210, "turn_aborted", { turn_id: "two", reason: "interrupted" }), closed()]],
] as const)("marks the first confirmed interruption %s", async (_, rows) => {
  const result = await tool([...rows]);
  expect(result).toMatchObject({ outcome: "cancelled", content: "" });
  expect(result?.commandOutcome).toBeUndefined();
});

it("keeps a confirmed stop when App Server repeats -1 on terminal handoff, without masking new evidence", async () => {
  const saved = await tool([start, abort, closed()]);
  const replay = (exitCode: number, id = "job") => codexTurnMessages({
    id: "one", status: "interrupted", items: [{
      id, type: "commandExecution", command: "cmd", status: "failed", exitCode, durationMs: 110,
    }],
  }, [saved!]).find(m => m.role === "tool");
  expect(replay(-1)).toMatchObject({ outcome: "cancelled", content: "" });
  expect(replay(-1)?.commandOutcome).toBeUndefined();
  expect(replay(7)).toMatchObject({ outcome: "failed", commandOutcome: { exitCode: 7 } });
  expect(replay(-1, "other")).toMatchObject({ outcome: "failed", commandOutcome: { exitCode: -1 } });
});

it.each([
  ["a prior failure replayed after stop", [start, closed(), abort, closed()]],
  ["another task starts before closure", [start, abort, next, closed()]],
  ["overlap not established", [start, abort, closed({}, { completed_at_ms: 199 })]],
  ["missing process identity", [start, abort, closed({ process_id: "" })]],
  ["different source", [start, abort, closed({ source: "other" })]],
  ["no start", [abort, closed()]],
  ["already completed", [start, event(150, "task_complete"), abort, closed()]],
  ["an ordinary exit code", [start, abort, closed({ exit_code: 7 })]],
  ["a different abort reason", [start, event(200, "turn_aborted", { reason: "other" }), closed()]],
] as const)("keeps the reported failure for %s", async (_, rows) => {
  const result = await tool([...rows]);
  expect(result).toMatchObject({ outcome: "failed", content: "old output", commandOutcome: { durationMs: 110 } });
});
