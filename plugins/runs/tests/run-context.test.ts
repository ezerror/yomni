import { expect, test } from "vitest";
import type { ChatMessage } from "@yomni/contracts";
import { cancellationReceiptId, selectRunContext } from "../src/run-context";
import { runContinuationInstruction } from "../src/run-continuation";

const message = (
  id: string,
  role: ChatMessage["role"],
  content: string,
): ChatMessage => ({ id, role, content, createdAt: "now" });
test("compiled input excludes old transcript without mutating stored messages", () => {
  const history: ChatMessage[] = [
    message("old", "user", "UNSELECTED_SECRET"),
    message("answer", "assistant", "old answer"),
    {
      ...message("new", "user", "selected evidence and current question"),
      contextMode: "compiled",
    },
  ];
  expect(selectRunContext(history)).toEqual({
    messages: [history[2]],
    compiled: true,
  });
  expect(history).toHaveLength(3);
});
test("ordinary input keeps native history even after an earlier compiled turn", () => {
  const history: ChatMessage[] = [
    { ...message("old", "user", "compiled evidence"), contextMode: "compiled" },
    message("answer", "assistant", "answer"),
    message("new", "user", "ordinary followup"),
  ];
  expect(selectRunContext(history)).toEqual({
    messages: history,
    compiled: false,
  });
});

test("a cancellation receipt is display-only while partial output stays in model history", () => {
  const runId = "original" as NonNullable<ChatMessage["sourceRunId"]>;
  const receipt: ChatMessage = {
    ...message(cancellationReceiptId(runId), "assistant", ""),
    sourceRunId: runId,
    outcome: "cancelled",
  };
  const input = message("first", "user", "first request");
  const activity = message("progress", "assistant", "already ran the command");
  const next = message("next", "user", "continue");
  const history = [input, activity, receipt, next];
  expect(selectRunContext(history).messages).toEqual([input, activity, next]);
  expect(history).toContain(receipt);
});

test("continuation uses the interrupted context without sending presentation records", () => {
  const compiled = {
    ...message("first", "user", "selected evidence"),
    contextMode: "compiled" as const,
  };
  const partial = message("partial", "assistant", "work already done");
  const interruption: ChatMessage = {
    ...message("interruption", "system", ""),
    runInterruption: { startMessageId: compiled.id, status: "interrupted" },
  };
  const continuation: ChatMessage = {
    ...message("continue", "system", ""),
    continuationOf: "original" as NonNullable<ChatMessage["continuationOf"]>,
  };
  expect(selectRunContext([
    message("earlier", "user", "outside the compiled boundary"),
    compiled, partial, interruption, continuation,
  ])).toEqual({
    compiled: true,
    messages: [compiled, partial, message("continue", "user", runContinuationInstruction)],
  });
  expect(continuation.content).toBe("");
});
