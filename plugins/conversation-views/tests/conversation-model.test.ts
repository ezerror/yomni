import { expect, test, vi } from "vitest";
import type {
  Conversation,
  ModelProfile,
  ModelSelection,
} from "@yomni/contracts";
import {
  conversationModel,
  conversationModelLocked,
  conversationTranscriptMode,
  saveConversationModel,
  supportsConversationExecutor,
} from "../ui/features/chat/conversation-model";
import { piChatHarness, yomniChatHarness } from "../ui/features/chat/tab-launch-runtimes";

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
    expect(conversationModel({ ...first, id: "restored" as Conversation["id"], modelSelection: changed }, defaults)).toEqual(changed);
    expect(conversationModel({ ...first, modelSelection: changed }, changed)).toEqual(defaults);
    expect(
      conversationModel({ ...second, projectId: "other" }, defaults),
    ).toEqual(defaults);
    expect(
      conversationModel(
        {
          ...first,
          id: "history" as import("@yomni/contracts").SessionId,
          pendingObservations: [
            {
              selection: changed,
              runId: "run" as import("@yomni/contracts").RunId,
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

test("draft roles follow the selected engine's tool ownership", () => {
  const profile: ModelProfile = {
    id: "fixture",
    name: "Fixture",
    protocol: "openai-responses",
    baseUrl: "",
    defaultModel: "example",
    models: ["example"],
    hasApiKey: false,
    enabled: true,
    updatedAt: "",
    harnesses: [
      {
        id: "worker",
        name: "Worker",
        provider: "external",
        protocol: "openai-responses",
      },
      { id: "managed", name: "Managed", provider: "host" },
    ],
  };
  const selection: ModelSelection = {
    profileId: profile.id,
    model: profile.defaultModel,
    reasoningEffort: "default",
  };
  const agentProfile: ModelProfile = {
    ...profile,
    harnesses: [],
    connection: { kind: "agent", adapterId: "other-cli", instanceId: "local" },
  };

  expect(supportsConversationExecutor(profile, selection)).toBe(false);
  expect(
    supportsConversationExecutor(profile, { ...selection, harness: "managed" }),
  ).toBe(true);
  expect(supportsConversationExecutor(agentProfile, selection)).toBe(false);
  expect(conversationTranscriptMode(agentProfile, selection)).toBe("cli");
  expect(conversationTranscriptMode(profile, selection)).toBe("yomni");
  expect(conversationTranscriptMode(profile, { ...selection, harness: yomniChatHarness })).toBe("yomni");
  expect(conversationTranscriptMode(profile, { ...selection, harness: "worker" })).toBe("cli");
  expect(conversationTranscriptMode(undefined, { ...selection, harness: piChatHarness })).toBe("cli");
});
