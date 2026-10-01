import { expect, it } from "vitest";
import type { Conversation, SessionId } from "@modera/contracts";
import { SessionDraftStore } from "../apps/desktop/src/main/services/session-draft-store";

function draft(id: string, projectId: string): Conversation {
  return {
    id: id as SessionId,
    projectId,
    title: "新对话",
    createdAt: "now",
    updatedAt: "now",
    messages: [],
  };
}

it("bounds uncommitted drafts and discards only the removed project", () => {
  const store = new SessionDraftStore(2);
  store.add(draft("old", "other"));
  store.add(draft("one", "removed"));
  store.add(draft("two", "other"));
  expect(store.get("old" as SessionId)).toBeUndefined();
  store.discardProject("removed");
  expect(store.get("one" as SessionId)).toBeUndefined();
  expect(store.get("two" as SessionId)?.projectId).toBe("other");
  store.remove("two" as SessionId);
  expect(store.get("two" as SessionId)).toBeUndefined();
});
