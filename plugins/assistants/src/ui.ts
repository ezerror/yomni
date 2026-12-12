import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";

import type {
  PluginContext,
  PluginCommandExecution,
  PluginServiceMethod,
  ConversationExecutorCatalog,
} from "@yomni/contracts";
import type { AssistantService } from "./assistant-service";
import { z } from "zod";
import { AssistantUiOperations } from "./ui-operation-jobs";
import type { GroupChatService } from "./group-chat-service";
import { assistantModelSelection } from "./provider";
import { GROUP_MAX_MEMBERS, GROUP_MIN_MEMBERS } from "../shared/group-chat";

type DomainPluginContext = PluginContext;
const request = z
  .object({ operation: z.string().min(1), input: z.unknown().optional() })
  .strict();
const selected = z.object({ id: z.string().uuid() }).passthrough();
const operationTarget = z.object({ id: z.string().uuid() }).strict();
const groupMembers = z.array(z.string().uuid()).max(GROUP_MAX_MEMBERS);
const groupConfigure = z
  .object({
    name: z.string().trim().min(1).max(100),
    memberIds: groupMembers.min(GROUP_MIN_MEMBERS),
  })
  .strict();
const groupSend = operationTarget.extend({
  content: z.string().trim().min(1).max(8_000),
  memberIds: groupMembers.optional(),
  selection: assistantModelSelection,
});
const backgroundMethods = new Set([
  "memoryManage",
  "memorySave",
  "memoryRemove",
]);
/** One declared, owner-bound UI command. Domain calls still use ordinary public services. */
export function assistantUi(
  host: DomainPluginContext,
  service: () => AssistantService,
  group?: {
    rooms: GroupChatService;
    workspaceSession(room: { id: string; name: string }): Promise<string>;
  },
) {
  const operations = new AssistantUiOperations(host, service());
  return async (
    raw: unknown,
    execution: PluginCommandExecution,
    methods: Record<string, PluginServiceMethod>,
  ): Promise<unknown> => {
    const value = request.parse(raw);
    const signal = AbortSignal.any([host.signal, execution.context.signal]);
    signal.throwIfAborted();
    if (group) {
      const { rooms, workspaceSession } = group;
      switch (value.operation) {
        case "groupList":
          return rooms.list();
        case "groupGet":
          return rooms.get(operationTarget.parse(value.input).id);
        case "groupCreate":
          return rooms.create(groupConfigure.parse(value.input));
        case "groupUpdate": {
          const { id, ...input } = groupConfigure
            .extend({ id: operationTarget.shape.id })
            .parse(value.input);
          return rooms.update(id, input);
        }
        case "groupRemove":
          return rooms.remove(operationTarget.parse(value.input).id);
        case "groupSend": {
          const { memberIds, ...input } = groupSend.parse(value.input);
          return rooms.send({ ...input, ...(memberIds ? { memberIds } : {}) });
        }
        case "groupQuestionDraft":
        case "groupPickQuestionFiles": {
          const input = z.object({draftId:z.string().uuid(), answer:z.unknown().optional()}).strict().parse(value.input);
          const picker = host.services?.questionFiles;
          if (!picker) throw new Error("File selection is unavailable.");
          return picker.call(value.operation === "groupQuestionDraft" ? "draft" : "pick", input, {signal});
        }
        case "groupRespond":
          return rooms.respond(
            operationTarget
              .extend({
                interactionId: z.string().min(1),
                value: z.union([z.boolean(), z.string(), z.null()]),
              })
              .parse(value.input),
          );
        case "groupStop":
          return rooms.stop(operationTarget.parse(value.input).id);
        case "groupRetry": {
          const { id, messageId } = operationTarget
            .extend({ messageId: z.string().uuid() })
            .parse(value.input);
          return rooms.retry(id, messageId);
        }
        case "groupWorkspace": {
          const room = await rooms.get(operationTarget.parse(value.input).id);
          return workspaceSession(room);
        }
      }
    }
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
            ? "伙伴记忆"
            : "Companion memory",
          (backgroundSignal) =>
            method.call(input, { ...context, signal: backgroundSignal }),
        );
      }
      return method.call(value.input, context);
    }
    if (value.operation === "executors") {
      const projectId = execution.context.projectId;
      return host.services!.executors!.call(
        "list",
        projectId ? { projectId } : {},
        scope,
      ) as Promise<ConversationExecutorCatalog>;
    }
    if (value.operation === "tools") {
      const catalog = host.services?.toolsCatalog;
      if (!catalog)
        throw new Error(
          "Tool settings are unavailable. Enable the tools provider and reopen companion settings.",
        );
      return new AgentToolsClient({ catalog }, scope).settings({
        scope: {
          ...(context.projectId ? { projectId: context.projectId } : {}),
          ...(context.sessionId ? { sessionId: context.sessionId } : {}),
        },
      });
    }
    if (value.operation === "conversationOwnership") {
      const target = operationTarget.parse(value.input);
      let conversation;
      try {
        conversation = await service().conversation(
          target.id as import("@yomni/contracts").SessionId,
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
        target.id as import("@yomni/contracts").SessionId,
      );
      if (!conversation?.assistant)
        throw new Error(
          "This conversation is unavailable. Choose another companion conversation.",
        );
      if (value.operation === "conversationGet") return conversation;
      const client = conversationWorkflowClient(
        {
          query: host.services!.workflowQuery!,
          write: host.services!.workflowWrite!,
        },
        {
          signal,
          ...(conversation.projectId
            ? { projectId: conversation.projectId }
            : {}),
        },
      );
      const sessionId = conversation.id;
      if (value.operation === "conversationRemove")
        return client.delete(sessionId, {
          owners: [host.pluginId],
          forgetDerivedData: target.forgetDerivedData === true,
        });
      return client.update(
        sessionId,
        z
          .object({
            title: z.string().trim().min(1).max(300).optional(),
            pinned: z.boolean().optional(),
            pinScope: z.enum(["global", "project"]).optional(),
            archived: z.boolean().optional(),
          })
          .strict()
          .transform(({ title, pinned, pinScope, archived }) => ({
            ...(title !== undefined ? { title } : {}),
            ...(pinned !== undefined ? { pinned } : {}),
            ...(pinScope !== undefined ? { pinScope } : {}),
            ...(archived !== undefined ? { archived } : {}),
          }))
          .parse(target.patch),
      );
    }
    throw new Error(
      "This operation is unavailable. Reopen the companion and try again.",
    );
  };
}
