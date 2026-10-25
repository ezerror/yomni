import { z } from "zod";
import {
  CONVERSATION_CATALOG_CONTRACT,
  CONVERSATION_OPERATIONS_CONTRACT,
  PROJECT_CATALOG_CONTRACT,
  PROJECT_OPERATIONS_CONTRACT,
  type ConversationWorkspace,
  type Project,
  type PluginContext,
  type ConversationPatch,
  type PluginAccessDefinition,
  type PluginPermissionDefinition,
  type PluginServiceMethod,
  type ServiceCallContext,
  type SessionId,
} from "@anypal/contracts";
import type { PluginSource } from "@anypal/plugin-host";
import type { ConversationService } from "../../services/conversation-service";
import type { AttachmentService } from "../../extensions/attachment-service";
import type { HistoryIndexClient } from "../../infrastructure/history-index-client";
import type { RunService } from "../../services/run-service";
import { searchConversations } from "../../services/conversation-search";
import { HostError } from "../../infrastructure/host-error";

export const CONVERSATION_OWNER = "pal.app-conversations";
export const CONVERSATION_READ = `${CONVERSATION_OWNER}.read`;
export const CONVERSATION_WRITE = `${CONVERSATION_OWNER}.write`;
const READ_CONTRACT = CONVERSATION_CATALOG_CONTRACT.contract;
const WRITE_CONTRACT = CONVERSATION_OPERATIONS_CONTRACT.contract;
const id = z.string().uuid();
const project = z.string().min(1).max(80);
const sessionInput = z.object({ id, projectId: project.optional() }).strict();
const messageInput = z
  .object({ id, projectId: project, messageId: z.string().min(1).max(200) })
  .strict();
const patch = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    pinned: z.boolean().optional(),
    pinScope: z.enum(["project", "global"]).optional(),
    archived: z.boolean().optional(),
    hidden: z.boolean().optional(),
    goalAction: z.enum(["pause", "resume", "clear", "complete"]).optional(),
  })
  .strict();
const permissions: readonly PluginPermissionDefinition[] = [
  {
    id: CONVERSATION_READ,
    title: "读取会话",
    description: "查询会话、消息与工作目录，并订阅保存后的变化",
    scope: "project",
  },
  {
    id: CONVERSATION_WRITE,
    title: "修改会话",
    description: "创建、编辑、分支、删除会话及管理待发送消息",
    scope: "project",
  },
];

export function conversationOperationsSource(ports: {
  conversations: ConversationService;
  attachments: Pick<AttachmentService, "clone" | "remove">;
  historyIndex: Pick<HistoryIndexClient, "search">;
  runs(): Pick<RunService, "deleteSession" | "deleteMessageTurn">;
}): PluginSource {
  const { conversations, attachments, historyIndex } = ports;
  const buildServices = (activation: PluginContext) => {
    // Pin project service handles to this activation; old calls cannot use a reloaded provider.
    const projects = activation.services!.projects!;
    const projectOperations = activation.services!.projectOperations!;
    const scopedProject = async (
      value: string,
      context: ServiceCallContext,
    ) => {
      if (context.projectId && context.projectId !== value)
        throw new Error("Project scope mismatch");
      const found = (await projects.call(
        "get",
        { id: value },
        { projectId: value, signal: context.signal },
      )) as Project;
      return found.id;
    };
    const session = async (
      value: { id: string; projectId?: string | undefined },
      context: ServiceCallContext,
    ) => {
      if (context.sessionId && context.sessionId !== value.id)
        throw new Error("Conversation scope mismatch");
      const found = await conversations.get(value.id as SessionId);
      if (!found || found.deletedAt)
        throw new HostError(
          "NOT_FOUND",
          "conversation",
          "Conversation unavailable",
          false,
        );
      context.signal.throwIfAborted();
      await scopedProject(found.projectId, context);
      if (value.projectId && value.projectId !== found.projectId)
        throw new Error("Project scope mismatch");
      return found;
    };
    const read = (call: PluginServiceMethod["call"]): PluginServiceMethod => ({
      requiredPermissions: [CONVERSATION_READ],
      timeoutMs: 30000,
      call,
    });
    const write = (call: PluginServiceMethod["call"]): PluginServiceMethod => ({
      requiredPermissions: [CONVERSATION_WRITE],
      timeoutMs: 120000,
      call,
    });
    const reads: Record<string, PluginServiceMethod> = {
      list: read(async (raw, context) =>
        conversations.list(
          await scopedProject(
            z.object({ projectId: project }).strict().parse(raw).projectId,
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
            projectIds: z.array(project).min(1).max(100),
            query: z.string().max(200),
          })
          .strict()
          .parse(raw);
        const selected = await Promise.all(
          [...new Set(value.projectIds)].map((value) =>
            scopedProject(value, context),
          ),
        );
        return searchConversations(
          conversations,
          historyIndex,
          selected,
          value.query,
        );
      }),
      workspace: read(async (raw, context): Promise<ConversationWorkspace> => {
        const value = z
          .object({ projectId: project, sessionId: id.optional() })
          .strict()
          .parse(raw);
        await scopedProject(value.projectId, context);
        const scope = { projectId: value.projectId, signal: context.signal };
        const projectPath = (await projects.call(
          "workspacePath",
          { id: value.projectId },
          scope,
        )) as string | undefined;
        if (!value.sessionId)
          return {
            projectId: value.projectId,
            source: projectPath ? "project" : "session",
            ...(projectPath ? { path: projectPath } : {}),
          };
        const found = await session(
          { id: value.sessionId, projectId: value.projectId },
          context,
        );
        const task = await conversations.scheduledWorkspace(
          value.sessionId,
          value.projectId,
        );
        const workspaceSession = await conversations.workspaceSession(
          value.sessionId,
          value.projectId,
        );
        const path = task?.released
          ? undefined
          : (task?.path ?? found.workspaceBinding?.path ??
            ((await projects.call(
              "workspacePath",
              { id: value.projectId, sessionId: workspaceSession },
              scope,
            )) as string | undefined));
        await session(
          { id: value.sessionId, projectId: value.projectId },
          context,
        );
        return {
          projectId: value.projectId,
          sessionId: value.sessionId,
          source: task ? "task" : found.workspaceBinding ? "resource" : projectPath ? "project" : "session",
          ...(found.workspaceBinding && !task ? { resourceId: found.workspaceBinding.resourceId } : {}),
          ...(path ? { path } : {}),
        };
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
          .object({ projectId: project, hidden: z.boolean().optional() })
          .strict()
          .parse(raw);
        await scopedProject(value.projectId, context);
        const created = await conversations.create(
          value.projectId,
          value.hidden ? { hidden: true } : undefined,
        );
        await projectOperations.call(
          "ensureWorkspace",
          { id: created.projectId, sessionId: created.id },
          { projectId: created.projectId, signal: context.signal },
        );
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
        return ports
          .runs()
          .deleteSession(value.id as SessionId, value.forgetDerivedData);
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
        return ports
          .runs()
          .deleteMessageTurn(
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
          (id) => attachments.clone(id),
          (ids) => attachments.remove(ids),
          value.editContent,
        );
      }),
      clearQueue: write(async (raw, context) => {
        const value = z
          .object({
            id,
            projectId: project,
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
    return { reads, writes };
  };
  const readMethods = [
    "list",
    "get",
    "search",
    "workspace",
    "previewMessageDeletion",
  ];
  const writeMethods = [
    "create",
    "update",
    "remove",
    "setBookmark",
    "deleteMessageTurn",
    "fork",
    "clearQueue",
    "changeQueuedInput",
  ];
  const access: PluginAccessDefinition[] = [
    ...readMethods.map((operation) => ({
      id: `${CONVERSATION_OWNER}.catalog.${operation}`,
      title: operation,
      description: `Read conversation data: ${operation}`,
      effect: "read" as const,
      scope: "conversation" as const,
      target: {
        kind: "service-method" as const,
        contract: READ_CONTRACT,
        operation,
      },
    })),
    ...writeMethods.map((operation) => ({
      id: `${CONVERSATION_OWNER}.operations.${operation}`,
      title: operation,
      description: `Modify conversations: ${operation}`,
      effect: "write" as const,
      scope: "conversation" as const,
      target: {
        kind: "service-method" as const,
        contract: WRITE_CONTRACT,
        operation,
      },
    })),
    {
      id: `${CONVERSATION_OWNER}.catalog.changed`,
      title: "会话变化",
      description: "订阅数据保存后的变化通知",
      effect: "observe",
      scope: "conversation",
      target: {
        kind: "service-event",
        contract: READ_CONTRACT,
        operation: "changed",
      },
    },
  ];
  return {
    manifest: {
      apiVersion: 1,
      id: CONVERSATION_OWNER,
      name: "Conversations",
      version: "1.0.0",
      main: "embedded",
      category: "system",
      activationScope: "global",
      permissions: [
        CONVERSATION_READ,
        CONVERSATION_WRITE,
        "pal.app-projects.read",
        "pal.app-projects.write",
      ],
      contributions: ["permissions"],
      consumes: {
        projects: { ...PROJECT_CATALOG_CONTRACT, autoBind: true },
        projectOperations: { ...PROJECT_OPERATIONS_CONTRACT, autoBind: true },
      },
      declarations: { provides: { permissions, access } },
      provides: {
        [`${CONVERSATION_OWNER}.catalog`]: CONVERSATION_CATALOG_CONTRACT,
        [`${CONVERSATION_OWNER}.operations`]: CONVERSATION_OPERATIONS_CONTRACT,
      },
    },
    async load() {
      return {
        async activate(activation) {
          const { reads, writes } = buildServices(activation);
          return {
            permissions,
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
                          (!context.sessionId ||
                            context.sessionId === change.sessionId)
                        )
                          emit(change);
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
        },
      };
    },
  };
}
