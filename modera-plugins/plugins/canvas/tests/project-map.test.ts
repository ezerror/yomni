import { expect, test } from "vitest";
import { projectMap } from "../src/project-map";
import type { NativeTranscript } from "../src/native-turns";

const source: NativeTranscript = { sessionId: "s1", omittedMessages: 0, messages: [
  { id: "u1", role: "user", text: "First" }, { id: "a1", role: "assistant", text: "Answer" },
  { id: "u2", role: "user", text: "Follow up" }, { id: "a2", role: "assistant", text: "Next" },
] };
test("draws selected-passage branches beside their parent without duplicating inherited turns", () => {
  const branch: NativeTranscript = { sessionId: "s2", omittedMessages: 0, branchedFrom: { sessionId: "s1", messageId: "a1", inheritedUserMessageIds: ["copy-u1"] }, messages: [
    { id: "copy-u1", role: "user", text: "First" }, { id: "copy-a1", role: "assistant", text: "Answer" },
    { id: "u3", role: "user", text: "Explain selection" }, { id: "a3", role: "assistant", text: "Explanation" },
  ] };
  const graph = projectMap([source, branch]);
  expect(graph.turns.map(turn => turn.id)).toEqual(["u1", "u2", "u3"]);
  expect(graph.edges).toContainEqual({ id: "s1:u1>s2:u3", source: "s1:u1", target: "s2:u3", branch: true });
  expect(graph.positions.get("s2:u3")!.x).toBeGreaterThan(graph.positions.get("s1:u1")!.x);
});
test("reading another session does not remove the existing project nodes", () => {
  const other: NativeTranscript = { sessionId: "s2", omittedMessages: 0, messages: [{ id: "u3", role: "user", text: "Independent" }] };
  expect(projectMap([source, other], other).turns).toHaveLength(3);
  expect(projectMap([source, other], source).turns).toHaveLength(3);
});
test("current live projection updates its node, retaining the other session's graph", () => {
  const live = { ...source, live: { text: "Live", thinking: "", runId: "r" } };
  const graph = projectMap([source], live);
  expect(graph.turns).toHaveLength(2);
  expect(graph.turns[1]?.running).toBe(true);
  expect(graph.turns[1]?.answer).toContain("Live");
});

test("live text preserves authoritative attachment metadata and material layout reserves a separate lane", () => {
  const attachments = Array.from({ length: 4 }, (_, index) => ({ id: `file-${index}`, name: `Evidence ${index}.txt`, mimeType: "text/plain", size: 20 }));
  const saved: NativeTranscript = { ...source, messages: source.messages.map(message => message.id === "u1" ? { ...message, attachments } : message) };
  const other: NativeTranscript = { sessionId: "s2", omittedMessages: 0, messages: [{ id: "u3", role: "user", text: "Other" }] };
  const graph = projectMap([saved, other], source);
  expect(graph.turns[0]!.attachments).toEqual(attachments);
  expect(graph.positions.get("s1:u2")!.y - graph.positions.get("s1:u1")!.y).toBeGreaterThanOrEqual(4 * 190);
  expect(graph.positions.get("s2:u3")!.x - graph.positions.get("s1:u1")!.x).toBe(780);
  const removed = { ...source, messages: source.messages.map(message => ({ ...message, attachments: [] })) };
  expect(projectMap([saved], removed).turns[0]!.attachments).toBeUndefined();
});

test("live display merging retains saved model metadata by exact assistant message identity", () => {
  const saved: NativeTranscript = { ...source, messages: source.messages.map(message => message.id === "a1" ? { ...message, model: "saved-model" } : message) };
  expect(projectMap([saved], source).turns[0]?.models).toEqual(["saved-model"]);
  const changed: NativeTranscript = { ...source, messages: source.messages.map(message => message.id === "a1" ? { ...message, model: "current-model" } : message) };
  expect(projectMap([saved], changed).turns[0]?.models).toEqual(["current-model"]);
  expect(projectMap([saved], { ...source, messages: source.messages.slice(2) }).turns[0]?.models).toBeUndefined();
});
