import { expect, it } from "vitest";
import type { ChatMessage } from "@modera/contracts";
import { reconcileMessages } from "../apps/desktop/src/renderer/src/features/chat/stable-messages";
import { committedDraft } from "../apps/desktop/src/renderer/src/features/chat/process-render-identity";
const message = (id: string, content: string): ChatMessage => ({
  id,
  role: "assistant",
  content,
  createdAt: "",
});
it("reuses unchanged snapshot objects but updates edits and tool results", () => {
  const old = [message("one", "old"), message("two", "unchanged")];
  const next = reconcileMessages(old, [
    message("one", "edited"),
    message("two", "unchanged"),
  ]);
  expect(next[0]).not.toBe(old[0]);
  expect(next[1]).toBe(old[1]);
  expect(
    reconcileMessages(
      old,
      old.map((value) => ({ ...value })),
    ),
  ).toBe(old);
  expect(reconcileMessages(old, [old[1]!])).toEqual([old[1]]);
});
it("keeps a live message identity across a newly committed checkpoint", () => {
  const draft = {
    ...message("draft", "Working"),
    thinking: "Reason",
    toolCalls: [{ id: "call", name: "read", input: {} }],
  };
  const saved = { ...draft, id: "saved", content: "Working on it" };
  expect(committedDraft(draft, new Set(), [saved])).toBe(saved);
  expect(committedDraft(draft, new Set([saved.id]), [saved])).toBeUndefined();
  expect(
    committedDraft(draft, new Set(), [{ ...saved, toolCalls: [] }]),
  ).toBeUndefined();
  expect(
    committedDraft(message("draft", ""), new Set(), [message("saved", "")]),
  ).toBeUndefined();
});
