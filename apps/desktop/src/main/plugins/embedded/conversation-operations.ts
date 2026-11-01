import { z } from "zod";
import {
  CONVERSATION_CATALOG_CONTRACT,
  CONVERSATION_OPERATIONS_CONTRACT,
  PROJECT_CATALOG_CONTRACT,
  WORKSPACE_RESOURCES_CONTRACT,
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
import { WorkspaceResourceClient } from "@anypal/plugin-sdk/workspace-resources";
import type { ConversationService } from "../../services/conversation-service";
import type { AttachmentService } from "../../extensions/attachment-service";
import type { HistoryIndexClient } from "../../infrastructure/history-index-client";
import type { RunService } from "../../services/run-service";
import { searchConversations } from "../../services/conversation-search";
import { HostError } from "../../infrastructure/host-error";
import {
  accessGroup,
  accessOperationId,
  describeAccess,
  type AccessDescription,
} from "./access-presentation";

export const CONVERSATION_OWNER = "pal.app-conversations";
export const CONVERSATION_READ = `${CONVERSATION_OWNER}.read`;
export const CONVERSATION_WRITE = `${CONVERSATION_OWNER}.write`;
const READ_CONTRACT = CONVERSATION_CATALOG_CONTRACT.contract;
const WRITE_CONTRACT = CONVERSATION_OPERATIONS_CONTRACT.contract;
const GROUP = accessGroup("pal.conversations", "Conversations", "会话");
const descriptions: Record<string, AccessDescription> = {
  list: [
    "List conversations",
    "Read conversations in a selected project",
    "列出会话",
    "读取所选项目中的会话列表",
  ],
  get: [
    "Read conversation details",
    "Read saved messages, settings and run state for a conversation",
    "读取会话详情",
    "读取会话保存的消息、设置和运行状态",
  ],
  search: [
    "Search conversations",
    "Search conversation titles and message content across selected projects",
    "搜索会话",
    "在所选项目中搜索会话标题和消息内容",
  ],
  workspace: [
    "Read conversation workspace",
    "Resolve the working directory and workspace source used by a conversation",
    "读取会话工作区",
    "查询会话使用的工作目录及其来源",
  ],
  previewMessageDeletion: [
    "Preview message deletion",
    "Read the messages and related data affected by deleting a turn",
    "预览消息删除",
    "查看删除一轮对话将影响的消息及相关数据",
  ],
  create: [
    "Create a conversation",
    "Create a conversation in a project and prepare its working directory",
    "创建会话",
    "在项目中创建会话并准备工作目录",
  ],
  update: [
    "Update conversation settings",
    "Change the title, pin, archive, visibility or goal state of a conversation",
    "修改会话设置",
    "修改会话标题、置顶、归档、可见性或目标状态",
  ],
  remove: [
    "Delete a conversation",
    "Delete a conversation and optionally forget data derived from it",
    "删除会话",
    "删除会话，并可选择清理由该会话生成的数据",
  ],
  setBookmark: [
    "Change a message bookmark",
    "Add or remove a bookmark on a message",
    "修改消息书签",
    "添加或移除消息书签",
  ],
  deleteMessageTurn: [
    "Delete a message turn",
    "Delete a reviewed conversation turn after checking its revision",
    "删除一轮消息",
    "核对版本后删除已预览的一轮对话",
  ],
  fork: [
    "Branch a conversation",
    "Create a conversation branch at a message and copy its attachments",
    "创建会话分支",
    "从指定消息创建会话分支并复制附件",
  ],
  clearQueue: [
    "Clear queued messages",
    "Remove the reviewed set of messages waiting to be sent",
    "清空待发送消息",
    "移除已核对的一组待发送消息",
  ],
  changeQueuedInput: [
    "Edit queued messages",
    "Edit, remove or reorder a message waiting to be sent",
    "调整待发送消息",
    "编辑、删除或调整待发送消息的顺序",
  ],
};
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
    const workspaces = new WorkspaceResourceClient(
      activation.services!.workspaceResources!,
    );
    const scopedProject = async (
      value: string,
      context: ServiceCallContext,
    ) => {
      if (context.projectId && context.projectId !== value)
        throw new Error("Project scope mismatch");
      if (value === "independent") return value;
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
        const projectPath =
          value.projectId === "independent"
            ? undefined
            : (
                (await projects.call(
                  "get",
                  { id: value.projectId },
                  scope,
                )) as Project
              ).path;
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
        let binding = found.workspaceBinding;
        if (!task && !binding && found.delegationSource) {
          const parent = await conversations.get(
            found.delegationSource.parentSessionId,
          );
          if (!parent || parent.projectId !== value.projectId)
            throw new Error("Parent workspace is unavailable");
          binding = parent.workspaceBinding;
        }
        const path = task?.released
          ? undefined
          : (task?.path ??
            (binding
              ? (await workspaces.resolve(binding.resourceId, scope)).path
              : projectPath));
        await session(
          { id: value.sessionId, projectId: value.projectId },
          context,
        );
        return {
          projectId: value.projectId,
          sessionId: value.sessionId,
          source: task
            ? "task"
            : binding
              ? "resource"
              : projectPath
                ? "project"
                : "session",
          ...(binding && !task ? { resourceId: binding.resourceId } : {}),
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
        if (value.projectId === "independent") {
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
    {
      id: CONVERSATION_READ,
      ...describeAccess(GROUP, [
        "Read conversations",
        "Read conversation messages and working directories, and observe saved changes",
        "读取会话",
        "读取会话消息与工作目录，并订阅保存后的变化",
      ]),
      effect: "read",
      effects: ["read", "observe"],
      scope: "project",
      target: { kind: "permission", id: CONVERSATION_READ },
    },
    {
      id: CONVERSATION_WRITE,
      ...describeAccess(GROUP, [
        "Manage conversations",
        "Create, edit, branch and delete conversations and queued messages",
        "管理会话",
        "创建、编辑、分支、删除会话并管理待发送消息",
      ]),
      effect: "write",
      scope: "project",
      target: { kind: "permission", id: CONVERSATION_WRITE },
    },
    ...readMethods.map((operation) => ({
      id: accessOperationId(`${CONVERSATION_OWNER}.catalog`, operation),
      ...describeAccess(GROUP, descriptions[operation]!),
      effect: "read" as const,
      scope: "conversation" as const,
      target: {
        kind: "service-method" as const,
        contract: READ_CONTRACT,
        operation,
      },
    })),
    ...writeMethods.map((operation) => ({
      id: accessOperationId(`${CONVERSATION_OWNER}.operations`, operation),
      ...describeAccess(GROUP, descriptions[operation]!),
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
      ...describeAccess(GROUP, [
        "Observe conversation changes",
        "Receive conversation updates after they are saved",
        "订阅会话变化",
        "接收会话保存后的更新",
      ]),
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

      permissions: [
        CONVERSATION_READ,
        CONVERSATION_WRITE,
        "pal.app-projects.read",
        "pal.workspace-resources.manage",
      ],
      contributions: ["permissions"],
      consumes: {
        projects: { ...PROJECT_CATALOG_CONTRACT, autoBind: true },
        workspaceResources: { ...WORKSPACE_RESOURCES_CONTRACT, autoBind: true },
      },
      declarations: {
        provides: { permissions, access },
        consumes: {
          access: [
            {
              id: "pal.app-projects.catalog.get",
              reason: "Check the project that owns a conversation",
            },
            {
              id: "pal.app-projects.catalog.snapshot",
              reason:
                "Reconcile conversation drafts with the current project catalog",
            },
            {
              id: "pal.app-projects.catalog.changed",
              reason: "Discard drafts after their project is removed",
            },
            {
              id: "pal.workspace-resources.resources.allocate",
              reason:
                "Allocate a directory resource for an independent conversation",
            },
          ],
        },
      },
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
