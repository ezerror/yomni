import { expect, test } from "vitest";
import { nativeDetailTurn } from "../apps/desktop/src/renderer/src/features/chat/native-detail-turn";

const messages = [
  { id: "u1", role: "user" },
  { id: "tool", role: "tool" },
  { id: "a1", role: "assistant" },
  { id: "u2", role: "user" },
  { id: "a2", role: "assistant" },
];
test("node detail retains its complete tool turn without later conversation turns", () => {
  const scope = nativeDetailTurn(messages, "u1");
  expect(scope.messages.map((message) => message.id)).toEqual([
    "u1",
    "tool",
    "a1",
  ]);
  expect(scope.latest).toBe(false);
  expect(messages).toHaveLength(5);
});
test("assistant anchors resolve to the owning question and latest turn permits live output", () => {
  expect(nativeDetailTurn(messages, "a1").messages).toEqual(
    messages.slice(0, 3),
  );
  expect(nativeDetailTurn(messages, "u2")).toEqual({
    messages: messages.slice(3),
    latest: true,
    found: true,
  });
});
test("missing or unowned anchors never silently display a different turn", () => {
  expect(nativeDetailTurn(messages, "deleted").found).toBe(false);
  expect(
    nativeDetailTurn([{ id: "orphan", role: "assistant" }], "orphan").messages,
  ).toEqual([]);
});
