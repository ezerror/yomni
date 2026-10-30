import { expect, test, vi } from "vitest";
import type { Conversation, ModelSelection } from "@anypal/contracts";
import {
  conversationModel,
  conversationModelLocked,
  saveConversationModel,
} from "../src/renderer/src/features/chat/conversation-model";

test("existing conversations retain independent choices without changing new conversation defaults", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  try {
    const defaults: ModelSelection = {
      profileId: "p",
      model: "default",
      reasoningEffort: "medium",
    };
    const changed: ModelSelection = {
      profileId: "cli",
      model: "other",
      reasoningEffort: "high",
      cliReasoning: "native",
    };
    const first = { projectId: "p", id: "first" } as Conversation;
    const second = { projectId: "p", id: "second" } as Conversation;
    saveConversationModel(first, defaults);
    saveConversationModel(second, changed);
    expect(conversationModel(first, changed)).toEqual(defaults);
    expect(conversationModel(second, defaults)).toEqual(changed);
    expect(conversationModel(null, defaults)).toEqual(defaults);
    expect(
      conversationModel({ ...second, projectId: "other" }, defaults),
    ).toEqual(defaults);
    expect(
      conversationModel(
        {
          ...first,
          id: "history" as import("@anypal/contracts").SessionId,
          pendingObservations: [
            {
              selection: changed,
              runId: "run" as import("@anypal/contracts").RunId,
              startMessageId: "start",
              endMessageId: "end",
            },
          ],
        } as Conversation,
        defaults,
      ),
    ).toEqual(changed);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("conversation model policies allow changes while fixed role tasks retain their policy", () => {
  const fixed = {
    executionBinding: { execution: {} },
  } as Conversation;
  expect(conversationModelLocked(null)).toBe(false);
  expect(conversationModelLocked(fixed)).toBe(true);
  expect(
    conversationModelLocked({
      ...fixed,
      executionBinding: {
        ...fixed.executionBinding!,
        modelPolicy: "conversation",
      },
    }),
  ).toBe(false);
  const selectable = {
    ...fixed,
    executionBinding: {
      ...fixed.executionBinding!,
      modelPolicy: "conversation",
    },
  } as Conversation;
  expect(conversationModelLocked(selectable)).toBe(false);
  expect(
    conversationModelLocked({
      ...selectable,
      delegateExecution: {} as NonNullable<Conversation["delegateExecution"]>,
    }),
  ).toBe(true);
});
