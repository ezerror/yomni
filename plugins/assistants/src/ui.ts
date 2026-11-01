import type { AgentPluginCapabilities } from "@anypal/plugin-sdk/agent";

import type {
  PluginContext,
  PluginCommandExecution,
  PluginServiceMethod,
  ConversationExecutorCatalog,
  ToolSettingsSnapshot,
} from "@anypal/contracts";
import type { AssistantService } from "./assistant-service";
import { z } from "zod";
import { AssistantUiOperations } from "./ui-operation-jobs";

type DomainPluginContext = PluginContext & AgentPluginCapabilities;
const request = z
  .object({ operation: z.string().min(1), input: z.unknown().optional() })
  .strict();
const selected = z.object({ id: z.string().uuid() }).passthrough();
const operationTarget = z.object({ id: z.string().uuid() }).strict();
const backgroundMethods = new Set([
  "memoryManage",
  "memorySave",
  "memoryRemove",
]);
/** One declared, owner-bound UI command. Domain calls still use ordinary public services. */
export function assistantUi(
  host: DomainPluginContext,
  service: () => AssistantService,
) {
  const operations = new AssistantUiOperations(host);
  return async (
    raw: unknown,
    execution: PluginCommandExecution,
    methods: Record<string, PluginServiceMethod>,
  ): Promise<unknown> => {
    const value = request.parse(raw);
    const signal = AbortSignal.any([host.signal, execution.context.signal]);
    signal.throwIfAborted();
    const scope = { signal };
    const context = {
      caller: host.pluginId,
      depth: 0,
      signal,
      ...(execution.context.projectId
        ? { projectId: execution.context.projectId }
        : {}),
      ...(execution.context.sessionId
        ? { sessionId: execution.context.sessionId }
        : {}),
    };
    if (value.operation === "operationResult")
      return operations.result(
        operationTarget.parse(value.input).id,
        execution.context,
      );
    const method = methods[value.operation];
    if (method) {
      if (backgroundMethods.has(value.operation)) {
        const input = structuredClone(value.input);
        return operations.start(
          execution.context,
          execution.request.locale.startsWith("zh")
            ? "助理记忆"
            : "Assistant memory",
          (backgroundSignal) =>
            method.call(input, { ...context, signal: backgroundSignal }),
        );
      }
      return method.call(value.input, context);
    }
    if (value.operation === "executors") {
      const projectId = "independent";
      return host.services!.executors!.call(
        "list",
        { projectId },
        scope,
      ) as Promise<ConversationExecutorCatalog>;
    }
    if (value.operation === "tools") {
      const options = await host.delegation?.options?.("independent");
      if (!options)
        throw new Error(
          "Tool settings are unavailable. Reopen assistant settings and try again.",
        );
      return {
        disabledOwners: [],
        disabledTools: [],
        tools: options.tools.map((tool) => ({
          owner: "",
          enabled: true,
          definition: {
            id: tool.id,
            title: tool.title,
            description: tool.title,
            requiredPermissions: [],
            inputSchema: { type: "object" },
          },
        })),
      } satisfies ToolSettingsSnapshot;
    }
    if (value.operation === "conversationOwnership") {
      const target = operationTarget.parse(value.input);
      let conversation;
      try {
        conversation = await service().conversation(
          target.id as import("@anypal/contracts").SessionId,
        );
      } catch {
        throw new Error(
          "Couldn't read this conversation. Reopen it and try again.",
        );
      }
      signal.throwIfAborted();
      if (!conversation)
        throw new Error(
          "This conversation is unavailable. Choose another conversation.",
        );
      return conversation.assistant ?? null;
    }
    if (
      ["conversationGet", "conversationUpdate", "conversationRemove"].includes(
        value.operation,
      )
    ) {
      const target = selected.parse(value.input);
      const conversation = await service().conversation(
        target.id as import("@anypal/contracts").SessionId,
      );
      if (!conversation?.assistant)
        throw new Error(
          "This conversation is unavailable. Choose another assistant conversation.",
        );
      if (value.operation === "conversationGet") return conversation;
      const scoped = { projectId: conversation.projectId, signal };
      if (value.operation === "conversationRemove")
        return host.services!.conversationOperations!.call(
          "remove",
          {
            id: target.id,
            ...(target.forgetDerivedData === true
              ? { forgetDerivedData: true }
              : {}),
          },
          scoped,
        );
      return host.services!.conversationOperations!.call(
        "update",
        {
          id: target.id,
          patch: z
            .object({ title: z.string().trim().min(1).max(300) })
            .strict()
            .parse(target.patch),
        },
        scoped,
      );
    }
    throw new Error(
      "This operation is unavailable. Reopen the assistant and try again.",
    );
  };
}
