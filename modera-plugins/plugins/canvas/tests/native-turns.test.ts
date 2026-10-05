import { expect, test } from "vitest";
import { nativeTurns, nativeTurnTitle } from "../src/native-turns";

test("turn identity stays separate from session identity and preserves branch anchors", () => {
  const origin = { sessionId: "parent", messageId: "anchor", inheritedUserMessageIds: ["first"] };
  const turns = nativeTurns({ sessionId: "branch", omittedMessages: 0, branchedFrom: origin, messages: [
    { id: "first", role: "user", text: "Inherited" },
    { id: "second", role: "user", text: "New turn" },
  ] });
  expect(turns.map(turn => [turn.sessionId, turn.id, turn.sessionTurn])).toEqual([["branch", "first", 1], ["branch", "second", 2]]);
  expect(turns[1]?.sessionOrigin).toEqual(origin);
});

test("partially loaded transcripts do not invent absolute turn numbers", () => {
  const turns = nativeTurns({ sessionId: "s", omittedMessages: 5, messages: [{ id: "later", role: "user", text: "Later" }] });
  expect(turns[0]?.sessionTurn).toBeUndefined();
  expect(turns[0]?.sessionId).toBe("s");
});

test("compiled input projects the original question rather than recursively copying prior context", () => {
  const turns = nativeTurns({ sessionId: "s", omittedMessages: 0, messages: [
    { id: "user", role: "user", text: "New question\n\n[Context: old parent]\nEXCLUDED_EVIDENCE", inputText: "New question" },
    { id: "answer", role: "assistant", text: "Complete answer" },
  ] });
  expect(turns[0]?.question).toBe("New question");
  expect(turns[0]?.answer).toBe("Complete answer");
});

test("persisted active runs mark only their exact question even without a live stream", () => {
  const messages = [{ id: "first", role: "user" as const, text: "First" }, { id: "next", role: "user" as const, text: "Next" }];
  for (const status of ["starting", "running", "pause-requested"] as const) {
    const turns = nativeTurns({ sessionId: "s", messages, omittedMessages: 0, run: { startMessageId: "first", status } });
    expect(turns.map(turn => turn.running)).toEqual([true, false]);
  }
  for (const startMessageId of [undefined, "missing"]) {
    const turns = nativeTurns({ sessionId: "s", messages, omittedMessages: 0, run: { ...(startMessageId ? { startMessageId } : {}), status: "running" } });
    expect(turns.every(turn => !turn.running)).toBe(true);
  }
  expect(nativeTurns({ sessionId: "s", messages, omittedMessages: 0, run: { startMessageId: "first", status: "paused" } })[0]).toMatchObject({ running: false, outcome: "paused" });
});

test("native user messages automatically become nodes and assistant/tool activity stays in its turn", () => {
  const transcript = { sessionId: "real", omittedMessages: 0, messages: [
    { id: "q1", role: "user" as const, text: "First" }, { id: "a1", role: "assistant" as const, text: "Progress" },
    { id: "t1", role: "tool" as const, text: "Tool result" }, { id: "a2", role: "assistant" as const, text: "Answer" },
    { id: "q2", role: "user" as const, text: "Follow up" },
  ], live: { runId: "run", text: "Streaming", thinking: "thinking" } };
  const turns = nativeTurns(transcript);
  expect(turns.map(turn => turn.id)).toEqual(["q1", "q2"]);
  expect(turns[0]?.messageIds).toEqual(["q1", "a1", "t1", "a2"]);
  expect(turns[0]?.answer).toBe("Progress\n\nAnswer");
  expect(turns[0]?.toolCount).toBe(1);
  expect(turns[1]?.toolCount).toBeUndefined();
  expect(turns[1]).toMatchObject({ sessionId: "real", running: true, answer: "Streaming" });
  expect(transcript.messages).toHaveLength(5);
});
test("deleted source messages remove their projection; no synthetic question is created for tool output", () => {
  expect(nativeTurns({ sessionId: "real", omittedMessages: 0, messages: [{ id: "tool", role: "tool", text: "result" }] })).toEqual([]);
});

test("compact titles omit appended context visually without changing the authoritative question", () => {
  const question = "Analyze the source\r\n\r\n[Context: material]\nFull material evidence";
  const turn = nativeTurns({ sessionId: "real", omittedMessages: 0, messages: [{ id: "user", role: "user", text: question }] })[0]!;
  expect(nativeTurnTitle(turn)).toBe("Analyze the source");
  expect(turn.question).toBe(question);
  expect(nativeTurnTitle({ question: "x".repeat(400) })).toHaveLength(200);
  expect(nativeTurnTitle({ question: "  First line\nAnother part of a genuine multiline question" })).toBe("First line");
});

test("attachment-only native questions use source names without modifying conversation content", () => {
  const attachments = [{ id: "file", name: "Research.pdf", mimeType: "application/pdf", size: 42 }];
  const turn = nativeTurns({ sessionId: "real", omittedMessages: 0, messages: [{ id: "user", role: "user", text: "   ", attachments }] })[0]!;
  expect(nativeTurnTitle(turn)).toBe("Research.pdf");
  expect(turn.question).toBe("   ");
  expect(turn.attachments).toEqual(attachments);
  expect(nativeTurnTitle({ question: "Compare sources", attachments })).toBe("Compare sources");
  expect(nativeTurnTitle({ question: "", attachments: [{ ...attachments[0]!, name: "x".repeat(250) }] })).toHaveLength(200);
});

test("native terminal outcomes stay bound to their question and preserve partial answers", () => {
  const messages = [{ id: "q1", role: "user" as const, text: "First" }, { id: "a1", role: "assistant" as const, text: "Done", outcome: "completed" as const }, { id: "q2", role: "user" as const, text: "Next" }, { id: "a2", role: "assistant" as const, text: "Partial", outcome: "cancelled" as const }];
  const turns = nativeTurns({ sessionId: "real", omittedMessages: 0, messages, run: { startMessageId: "q2", status: "failed" } });
  expect(turns[0]).toMatchObject({ outcome: "completed", answer: "Done" });
  expect(turns[1]).toMatchObject({ outcome: "failed", answer: "Partial", running: false });
  expect(nativeTurns({ sessionId: "real", omittedMessages: 0, messages: messages.slice(0, 3), run: { startMessageId: "q2", status: "cancelled" } })[1]).toMatchObject({ outcome: "cancelled", answer: "" });
  expect(nativeTurns({ sessionId: "real", omittedMessages: 0, messages, run: { status: "failed" } })[0]?.outcome).toBe("completed");
  expect(nativeTurns({ sessionId: "real", omittedMessages: 0, messages, run: { startMessageId: "missing", status: "failed" } })[1]?.outcome).toBe("cancelled");
});

test("execution models stay bound to their own turn and authoritative metrics win over startup fallback", () => {
  const messages = [{ id: "q1", role: "user" as const, text: "First" }, { id: "a1", role: "assistant" as const, text: "Answer", model: "first-model" }, { id: "a1b", role: "assistant" as const, text: "More", model: "first-model" }, { id: "q2", role: "user" as const, text: "Second" }];
  const turns = nativeTurns({ sessionId: "s", omittedMessages: 0, messages, actor: { name: "Reviewer", kind: "role" }, run: { startMessageId: "q2", status: "running", model: "second-model" } });
  expect(turns[0]?.models).toEqual(["first-model"]);
  expect(turns[1]?.models).toEqual(["second-model"]);
  expect(turns[0]?.actor).toEqual({ name: "Reviewer", kind: "role" });
  const answered = nativeTurns({ sessionId: "s", omittedMessages: 0, messages: [...messages, { id: "a2", role: "assistant", text: "Done", model: "reported-model" }], run: { startMessageId: "q2", status: "completed", model: "second-model" } });
  expect(answered[1]?.models).toEqual(["reported-model"]);
  expect(nativeTurns({ sessionId: "s", omittedMessages: 0, messages: messages.slice(3), run: { status: "running", model: "unbound-model" } })[0]?.models).toBeUndefined();
});
