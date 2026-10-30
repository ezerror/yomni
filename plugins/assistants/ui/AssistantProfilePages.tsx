import * as React from "react";
import { client } from "./client";
import { useMemo, useRef } from "react";
import "./assistant-memory-i18n";
import { modelEfforts } from "@anypal/model-catalog";
import { useTranslation } from "react-i18next";
import {
  unwrapHostResult,
  type ModelProfile,
  type SessionId,
} from "@anypal/contracts";
import {
  type AssistantSummary,
  type ConversationSummary,
} from "../shared/types";
import {
  AssistantMemoryWorkspace,
  assistantMemoryLabels,
  type AssistantMemoryClient,
  type AssistantMemoryWorkspaceLabels,
} from "./assistant-components";
import type { AssistantsController } from "./useAssistants";

export function AssistantMemoryPage({
  assistant,
  assistants,
  profiles,
  onOpenConversation,
}: {
  assistant: AssistantSummary;
  assistants: AssistantsController;
  profiles: readonly ModelProfile[];
  onOpenConversation?:
    | ((conversation: ConversationSummary) => void | Promise<void>)
    | undefined;
}) {
  const { t } = useTranslation("assistantMemory");
  const openConversation = useRef(onOpenConversation);
  openConversation.current = onOpenConversation;
  const api = useMemo<AssistantMemoryClient>(
    () => ({
      openConversation: async (sessionId) => {
        const summaries = unwrapHostResult(
          await client.assistants.conversations(assistant.id),
        );
        const target = summaries.find((item) => item.id === sessionId);
        if (target) await openConversation.current?.(target);
      },
      deleteConversation: async (sessionId, forget) => {
        await client.conversations.delete(sessionId as SessionId, forget);
      },
      request: async (operation, input) =>
        unwrapHostResult(
          await client.assistants.memory.request(
            assistant.id,
            operation,
            input,
          ),
        ),
      subscribe: (listener) => client.assistants.onChanged(listener),
    }),
    [assistant.id],
  );
  const labels = useMemo(
    () =>
      Object.fromEntries(
        Object.keys(assistantMemoryLabels).map((key) => [key, t(key)]),
      ) as AssistantMemoryWorkspaceLabels,
    [t],
  );
  const models = useMemo(
    () =>
      profiles
        .filter(
          (profile) =>
            profile.purpose !== "embedding" &&
            profile.connection?.kind !== "agent",
        )
        .flatMap((profile) =>
          profile.models.map((model) => ({
            label: `${profile.name} / ${model}`,
            selection: {
              profileId: profile.id,
              model,
              reasoningEffort:
                modelEfforts(profile, model)[0] ?? ("default" as const),
            },
          })),
        ),
    [profiles],
  );
  return (
    <AssistantMemoryWorkspace
      api={api}
      labels={labels}
      enabled={assistant.memoryEnabled}
      onEnabledChange={async (memoryEnabled) => {
        await assistants.update({ id: assistant.id, memoryEnabled });
      }}
      models={models}
    />
  );
}
