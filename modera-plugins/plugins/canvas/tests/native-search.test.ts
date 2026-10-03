import { expect, test } from "vitest";
import { searchNativeTurns } from "../src/native-search";
import type { NativeTurn } from "../src/native-turns";

const turn = (id: string, question: string, answer = ""): NativeTurn => ({ id, sessionId: "native", question, answer, messageIds: [id], running: false, truncated: false });

test("search uses actual current questions and answers without changing source text", () => {
  const turns = [turn("old", "First question", "Evidence from a PAPER"), turn("new", "A new topic")];
  expect(searchNativeTurns(turns, " paper ").results).toMatchObject([{ turn: { id: "old" }, field: "answer" }]);
  expect(searchNativeTurns(turns, "first paper").total).toBe(1);
  expect(searchNativeTurns(turns, "missing").total).toBe(0);
  expect(searchNativeTurns(turns, "").results.map(item => item.turn.id)).toEqual(["new", "old"]);
  expect(turns[0]!.answer).toBe("Evidence from a PAPER");
  expect(searchNativeTurns([turns[1]!], "paper").total).toBe(0);
});

test("attachment names and actual actor/model identities are searchable, reasoning is not", () => {
  const item = { ...turn("q", "分析上下文"), models: ["model-v2"], actor: { name: "Researcher", kind: "role" as const }, attachments: [{ id: "a", name: "Paper.pdf", mimeType: "application/pdf", size: 42 }], thinking: "private-reasoning" };
  expect(searchNativeTurns([item], "researcher model-v2").total).toBe(1);
  expect(searchNativeTurns([item], "paper.pdf").results[0]?.field).toBe("attachment");
  expect(searchNativeTurns([item], "上下文").total).toBe(1);
  expect(searchNativeTurns([item], "private-reasoning").total).toBe(0);
});

test("literal Unicode matching, bounded excerpts and result counts", () => {
  const item = turn("q", "ＡＢＣ [literal]", `${"x".repeat(400)} needle ${"y".repeat(400)}`);
  expect(searchNativeTurns([item], "abc [literal]").total).toBe(1);
  expect(searchNativeTurns([item], "needle").results[0]?.excerpt).toContain("needle");
  expect(searchNativeTurns([item], "needle").results[0]!.excerpt.length).toBeLessThanOrEqual(186);
  const many = Array.from({ length: 70 }, (_, index) => turn(String(index), "question"));
  expect(searchNativeTurns(many, "question")).toMatchObject({ total: 70, results: expect.any(Array) });
  expect(searchNativeTurns(many, "question").results).toHaveLength(50);
  expect(searchNativeTurns(many, "x".repeat(201)).total).toBe(0);
});
