import { z } from "zod";
import { AsyncResource } from "node:async_hooks";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { runExecutionClient } from "@yomni/plugin-sdk/run-execution";
import {
  CONVERSATION_CATALOG_CONTRACT,
  CONVERSATION_OWNER,
  CONVERSATION_READ,
  CONVERSATION_WRITE,
  CONVERSATION_OPERATIONS_CONTRACT,
  type Project,
  type PluginContext,
  type ConversationPatch,
  type PluginPermissionDefinition,
  type PluginServiceMethod,
  type ServiceCallContext,
  type SessionId,
} from "@yomni/contracts";
import type { PluginContributions } from "@yomni/contracts/plugin";
import { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";
import manifest from "../yomni-manifest.json";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { HistorySearchClient as SearchClient } from "@yomni/plugin-sdk/history-search";
import { conversationClient } from "./conversation-clients";
import {
  searchConversations,
  searchConversationUserMessages,
} from "./conversation-search";
import {
  CONVERSATION_QUESTION_SEARCH_QUERY_LIMIT,
  CONVERSATION_SEARCH_MESSAGE_LIMIT,
  CONVERSATION_SEARCH_PROJECT_LIMIT,
} from "../shared/search-limits";
import { HostError } from "./host-error";
const id = z.string().uuid();
const project = z.string().min(1).max(80);
const sessionInput = z.object({ id, projectId: project.optional() }).strict();
const userMessageSearchInput = z
  .object({
    sessionId: id,
    query: z.string().trim().max(CONVERSATION_QUESTION_SEARCH_QUERY_LIMIT),
    offset: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .default(0),
  })
  .strict();
const messageInput = z
  .object({
    id,
    projectId: project.optional(),
    messageId: z.string().min(1).max(200),
  })
  .strict();
const patch = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    pinned: z.boolean().optional(),
    workMode: z.enum(["coding", "office"]).optional(),
    pinScope: z.enum(["project", "global"]).optional(),
    archived: z.boolean().optional(),
    hidden: z.boolean().optional(),
    goalAction: z.enum(["pause", "resume", "clear", "complete"]).optional(),
  })
  .strict();
export function conversationOperations(
  activation: PluginContext,
): PluginContributions {
  const buildServices = () => {
    const conversations = conversationClient(activation);
    const owned = AsyncResource.bind(<T>(operation: () => T) => operation());
    const runs = () =>
      activation.services?.runQuery && activation.services?.runControl
        ? runExecutionClient({
            query: activation.services.runQuery,
            control: activation.services.runControl,
          })
        : undefined;
    // Pin project service handles to this activation; old calls cannot use a reloaded provider.
    const projectService = () => {
      const projects = activation.services?.projects;
      if (!projects)
        throw new Error(
          "Enable a project catalog provider to open this project",
        );
      return projects;
    };
    const workspaces = new WorkspaceResourceClient(
      activation.services!.workspaceResources!,
    );
    const scopedProject = async (
      value: string | undefined,
      context: ServiceCallContext,
    ) => {
      if (context.projectId && value && context.projectId !== value)
        throw new Error("Project scope mismatch");
      const selected = value ?? context.projectId;
      if (!selected) return undefined;
      const found = (await projectService().call(
        "get",
        { id: selected },
        { projectId: selected, signal: context.signal },
      )) as Project;
      return found.id;
    };
    const session = async (
      value: { id: string; projectId?: string | undefined },
      context: ServiceCallContext,
      requireBoundScope = false,
    ) => {
      if (
        (requireBoundScope || context.sessionId) &&
        context.sessionId !== value.id
      )
        throw new Error("Conversation scope mismatch");
      const client = requireBoundScope
        ? conversations.withScope({
            sessionId: value.id,
            ...(context.projectId ? { projectId: context.projectId } : {}),
            signal: context.signal,
          })
        : conversations;
      const found = await client.get(value.id as SessionId);
      if (!found || found.deletedAt)
        throw new HostError(
          "NOT_FOUND",
          "conversation",
          "Conversation unavailable",
          false,
        );
      context.signal.throwIfAborted();
      if (
        (requireBoundScope || context.projectId) &&
        context.projectId !== found.projectId
      )
        throw new Error("Project scope mismatch");
      if (found.projectId) await scopedProject(found.projectId, context);
      if (value.projectId && value.projectId !== found.projectId)
        throw new Error("Project scope mismatch");
      return found;
    };
    const read = (call: PluginServiceMethod["call"]): PluginServiceMethod => ({
      requiredPermissions: [CONVERSATION_READ],
      call: (input, context) => {
        assertServiceCallPermissions(context, [CONVERSATION_READ], {
          readOnly: true,
        });
        return owned(() => call(input, context));
      },
    });
    const write = (call: PluginServiceMethod["call"]): PluginServiceMethod => ({
      requiredPermissions: [CONVERSATION_WRITE],
      call: (input, context) => {
        assertServiceCallPermissions(context, [CONVERSATION_WRITE]);
        return owned(() => call(input, context));
      },
    });
    const reads: Record<string, PluginServiceMethod> = {
      list: read(async (raw, context) =>
        conversations.list(
          await scopedProject(
            z.object({ projectId: project.optional() }).strict().parse(raw)
              .projectId,
            context,
          ),
        ),
      ),
      get: read(async (raw, context) => {
        const value = sessionInput.parse(raw);
        const found = await conversations.get(value.id as SessionId);
        if (!found || found.deletedAt) return null;
        return session(value, context);
      }),
      search: read(async (raw, context) => {
        const value = z
          .object({
            projectIds: z
              .array(project.optional())
              .min(1)
              .max(CONVERSATION_SEARCH_PROJECT_LIMIT),
            query: z.string(),
            messagesPerConversation: z
              .number()
              .int()
              .min(1)
              .max(CONVERSATION_SEARCH_MESSAGE_LIMIT)
              .optional(),
          })
          .strict()
          .parse(raw);
        const selected = await Promise.all(
          [...new Set(value.projectIds)].map((value) =>
            scopedProject(value, context),
          ),
        );
        const signal = AbortSignal.any([context.signal, activation.signal]);
        let index: Promise<SearchClient | undefined> | undefined;
        return searchConversations(
          conversations.withScope({ signal }),
          {
            async search(projectId, query, offset) {
              index ??= (async () => {
                const handle =
                  activation.services?.historySearch ??
                  (await activation.selectService?.("historySearch", undefined, { signal }));
                return handle ? new SearchClient(handle) : undefined;
              })();
              return (await index)?.search(projectId, query, offset, { signal }) ?? null;
            },
          },
          selected,
          value.query,
          { signal, messagesPerConversation: value.messagesPerConversation },
        );
      }),
      searchUserMessages: read(async (raw, context) => {
        const { sessionId, query, offset } = userMessageSearchInput.parse(raw);
        const signal = AbortSignal.any([context.signal, activation.signal]);
        signal.throwIfAborted();
        const conversation = await session(
          { id: sessionId },
          { ...context, signal },
          true,
        );
        signal.throwIfAborted();
        return searchConversationUserMessages(conversation, query, offset);
      }),
      workspace: read(async (raw, context) => {
        const value = z
          .object({ projectId: project.optional(), sessionId: id.optional() })
          .strict()
          .parse(raw);
        if (value.sessionId)
          await session(
            {
              id: value.sessionId,
              ...(value.projectId ? { projectId: value.projectId } : {}),
            },
            context,
          );
        else await scopedProject(value.projectId, context);
        return new ConversationWorkspaceClient(
          activation.services!.workspaceBindings!,
        ).context(value, { signal: context.signal });
      }),
      previewMessageDeletion: read(async (raw, context) => {
        const value = messageInput.parse(raw);
        await session(value, context);
        return conversations.previewMessageDeletion(
          value.id as SessionId,
          value.projectId,
          value.messageId,
        );
      }),
    };
    const writes: Record<string, PluginServiceMethod> = {
      create: write(async (raw, context) => {
        const value = z
          .object({
            projectId: project.optional(),
            hidden: z.boolean().optional(),
            launchAgentId: z.string().trim().min(1).max(200).optional(),
          })
          .strict()
          .parse(raw);
        const selectedProject = await scopedProject(value.projectId, context);
        const created = await conversations.create(
          selectedProject,
          {
            ...(value.hidden ? { hidden: true } : {}),
            ...(value.launchAgentId ? { launchAgentId: value.launchAgentId } : {}),
          },
        );
        if (!selectedProject) {
          const resource = await workspaces.allocate(
            {},
            { signal: context.signal },
          );
          return conversations.setWorkspaceBinding(
            created.id,
            created.projectId,
            { resourceId: resource.id, path: resource.path },
          );
        }
        return created;
      }),
      update: write(async (raw, context) => {
        const value = z.object({ id, patch }).strict().parse(raw);
        await session(value, context);
        return conversations.update(
          value.id as SessionId,
          value.patch as ConversationPatch,
        );
      }),
      remove: write(async (raw, context) => {
        const value = z
          .object({ id, forgetDerivedData: z.boolean().default(false) })
          .strict()
          .parse(raw);
        await session(value, context);
        await conversations.delete(value.id as SessionId, {
          owners: [],
          forgetDerivedData: value.forgetDerivedData,
        });
        await runs()
          ?.cancelSession(value.id as SessionId)
          .catch((error) =>
            console.warn(
              "Deleted conversation run cancellation unavailable",
              error,
            ),
          );
      }),
      setBookmark: write(async (raw, context) => {
        const value = messageInput
          .extend({ bookmarked: z.boolean() })
          .parse(raw);
        await session(value, context);
        return conversations.setBookmark(
          value.id as SessionId,
          value.projectId,
          value.messageId,
          value.bookmarked,
        );
      }),
      deleteMessageTurn: write(async (raw, context) => {
        const value = messageInput
          .extend({ revision: z.string().regex(/^[a-f0-9]{64}$/) })
          .parse(raw);
        await session(value, context);
        if (await runs()?.isSessionBusy(value.id))
          throw new Error("Stop the current run before deleting messages");
        return conversations.deleteMessageTurn(
          value.id as SessionId,
          value.projectId,
          value.messageId,
          value.revision,
        );
      }),
      fork: write(async (raw, context) => {
        const value = messageInput
          .extend({ editContent: z.string().max(100000).optional() })
          .parse(raw);
        await session(value, context);
        return conversations.fork(
          value.id as SessionId,
          value.projectId,
          value.messageId,
          value.editContent,
        );
      }),
      clearQueue: write(async (raw, context) => {
        const value = z
          .object({
            id,
            projectId: project.optional(),
            expectedIds: z.array(id).min(1).max(16),
            expectedContents: z
              .array(z.string().max(100000))
              .min(1)
              .max(16)
              .optional(),
          })
          .strict()
          .parse(raw);
        await session(value, context);
        return conversations.clearQueuedInputs(
          value.id as SessionId,
          value.projectId,
          value.expectedIds,
          value.expectedContents,
        );
      }),
      changeQueuedInput: write(async (raw, context) => {
        const value = messageInput
          .extend({
            change: z.union([
              z.object({ content: z.string().max(100000) }).strict(),
              z.object({ remove: z.literal(true) }).strict(),
              z.object({ move: z.enum(["up", "down"]) }).strict(),
            ]),
          })
          .parse(raw);
        await session(value, context);
        return conversations.changeQueuedInput(
          value.id as SessionId,
          value.projectId,
          value.messageId,
          value.change,
        );
      }),
    };
    return { reads, writes, conversations };
  };
  const { reads, writes, conversations } = buildServices();
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      [`${CONVERSATION_OWNER}.catalog`]: {
        ...CONVERSATION_CATALOG_CONTRACT,
        methods: reads,
        events: {
          changed: {
            requiredPermissions: [CONVERSATION_READ],
            timeoutMs: 1800000,
            subscribe(emit, context) {
              return conversations.onChanged((change) => {
                if (
                  !context.signal.aborted &&
                  (!context.projectId ||
                    context.projectId === change.projectId) &&
                  (!context.sessionId || context.sessionId === change.sessionId)
                )
                  emit({ ...change, deleted: !!change.deleted });
              });
            },
          },
        },
      },
      [`${CONVERSATION_OWNER}.operations`]: {
        ...CONVERSATION_OPERATIONS_CONTRACT,
        methods: writes,
      },
    },
  };
}
