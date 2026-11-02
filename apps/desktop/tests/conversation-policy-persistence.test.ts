import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type {
  Conversation,
  ConversationExecutionBinding,
  SessionId,
} from "@anypal/contracts";
import { conversationOwner } from "./fixtures/conversation-owner";
it("commits a latest policy refresh while retaining the previous transcript and execution snapshot", async () => {
  const id = "b92b0581-5539-4209-a1a0-5640ff5befbc" as SessionId;
  const selection = {
    profileId: "api",
    model: "model",
    reasoningEffort: "medium" as const,
  };
  const initial: ConversationExecutionBinding = {
    reference: { source: "unrelated.provider.source", id: "role" },
    owner: "unrelated.provider",
    name: "Role",
    kind: "agent",
    revision: "old",
    execution: { prompt: "old", selection, toolIds: [], limits: {} },
    members: [],
  };
  const oldMessage = {
    id: "old",
    role: "user" as const,
    content: "Earlier work",
    createdAt: "2026-10-29T00:00:00Z",
  };
  const initialConversation: Conversation = {
    id,
    projectId: "project",
    title: "History",
    createdAt: oldMessage.createdAt,
    updatedAt: oldMessage.createdAt,
    messages: [oldMessage],
    executionBinding: initial,
  };
  const { conversations } = await conversationOwner({
    seed: [initialConversation],
  });
  const next = {
    ...initial,
    policyMode: "latest" as const,
    revision: "new",
    execution: { ...initial.execution, prompt: "new" },
  };
  const now = "2026-10-29T01:00:00Z";
  await conversations.beginRun(
    id,
    "project",
    { id: "next", role: "user", content: "Continue", createdAt: now },
    {
      version: 1,
      runId: randomUUID() as never,
      status: "starting",
      phase: "model",
      startedAt: now,
      updatedAt: now,
    },
    undefined,
    undefined,
    next,
  );
  const stored = (await conversations.get(id))!;
  expect(stored.executionBinding).toMatchObject({
    policyMode: "latest",
    revision: "new",
    execution: { prompt: "new" },
  });
  expect(initial.execution.prompt).toBe("old");
  expect(stored.messages[0]).toEqual(oldMessage);
});
