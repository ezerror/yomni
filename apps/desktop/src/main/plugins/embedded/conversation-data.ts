import type {
  PluginConversationEvent,
  PluginConversationEventsPage,
  PluginConversationSnapshot,
  PluginManifest,
  RunEvent,
  SessionId,
} from "@anypal/contracts";
import type { PluginSource } from "@anypal/plugin-host";
import type { ConversationService } from "../../services/conversation-service";
import { inheritedConversationOrigins } from "../../services/conversation-inherited-origins";
import { accessGroup } from "./access-presentation";

const OWNER = "pal.app-conversations";
const HISTORY = `${OWNER}.history`;
const EVENTS = `${OWNER}.events`;
const MAX_EVENTS = 512;
const GROUP = accessGroup("pal.conversations", "Conversations", "会话");

/** Product conversation code is packaged as a normal service provider. */
export function conversationDataSource(conversations: ConversationService): {
  source: PluginSource;
  publishRunEvent(event: RunEvent): void;
} {
  let cursor = 0;
  const retained: PluginConversationEvent[] = [];
  const listeners = new Set<(event: PluginConversationEvent) => void>();
  let queue = Promise.resolve();
  let activeSignal: AbortSignal | undefined;
  const append = (item: PluginConversationEvent) => {
    retained.push(item);
    if (retained.length > MAX_EVENTS) retained.shift();
    for (const listener of listeners) listener(item);
  };
  const created = (
    conversation: Awaited<ReturnType<ConversationService["get"]>>,
  ) => {
    if (!conversation || !activeSignal || activeSignal.aborted) return;
    const agent = conversation.delegationSource;
    if (!agent) return;
    append({
      cursor: ++cursor,
      projectId: conversation.projectId,
      sessionId: conversation.id,
      type: "agent.created",
      occurredAt: conversation.createdAt,
      agentName: agent.agentName,
      parentSessionId: agent.parentSessionId,
    });
  };
  const publishRunEvent = (event: RunEvent) => {
    const signal = activeSignal;
    if (!signal || signal.aborted) return;
    queue = queue
      .then(async () => {
        if (signal.aborted || activeSignal !== signal) return;
        const conversation = await conversations.get(event.sessionId);
        if (
          signal.aborted ||
          activeSignal !== signal ||
          !conversation ||
          conversation.deletedAt
        )
          return;
        const record: PluginConversationEvent = {
          cursor: ++cursor,
          projectId: conversation.projectId,
          sessionId: event.sessionId,
          runId: event.runId,
          type: event.type,
          occurredAt: new Date().toISOString(),
          ...(event.type === "tool.started" ? { tool: event.name } : {}),
          ...(event.type === "tool.finished"
            ? {
                ...(event.message.toolProvenance?.tool
                  ? { tool: event.message.toolProvenance.tool }
                  : {}),
                failed: event.message.outcome === "failed",
              }
            : {}),
          ...(event.type === "model.text.delta" ||
          event.type === "model.thinking.delta"
            ? { deltaLength: event.delta.length }
            : {}),
          ...(event.type === "run.metrics" ? { metrics: event.metrics } : {}),
        };
        append(record);
        if (conversation.delegationSource && event.type === "run.failed")
          append({
            cursor: ++cursor,
            projectId: conversation.projectId,
            sessionId: event.sessionId,
            runId: event.runId,
            type: "agent.error",
            occurredAt: new Date().toISOString(),
            agentName: conversation.delegationSource.agentName,
            parentSessionId: conversation.delegationSource.parentSessionId,
            failed: true,
          });
      })
      .catch((error) => {
        console.warn("Conversation event projection failed", error);
      });
  };
  const manifest: PluginManifest = {
    apiVersion: 1,
    id: OWNER,
    name: "Conversation Data",
    version: "1.0.0",
    main: "embedded",
    permissions: ["pal.history.read", "pal.runs.observe"],
    activationScope: "global",
    category: "system",
    description: "Project-scoped conversation snapshots and run events",
    declarations: {
      provides: {
        access: [
          {
            id: `${OWNER}.history.list`,
            group: GROUP,
            title: "List conversations",
            description: "Read the conversation list in a project",
            locales: {
              zh: { title: "会话列表", description: "读取项目内的会话列表" },
            },
            effect: "read",
            scope: "project",
            target: {
              kind: "service-method",
              contract: "pal.conversations.history",
              operation: "list",
            },
          },
          {
            id: `${OWNER}.history.snapshot`,
            group: GROUP,
            title: "Read conversation snapshot",
            description: "Read messages and run state from a conversation",
            locales: {
              zh: { title: "会话快照", description: "读取会话消息和运行状态" },
            },
            effect: "read",
            scope: "conversation",
            target: {
              kind: "service-method",
              contract: "pal.conversations.history",
              operation: "snapshot",
            },
          },
          {
            id: `${OWNER}.history.inherited-origins`,
            group: GROUP,
            title: "Resolve inherited message origins",
            description:
              "Resolve host-recorded branch origins for inherited text",
            locales: {
              zh: {
                title: "查找继承消息来源",
                description: "根据会话分支记录查找继承文本的原始会话",
              },
            },
            effect: "read",
            scope: "conversation",
            target: {
              kind: "service-method",
              contract: "pal.conversations.history",
              operation: "inheritedOrigins",
            },
          },
          {
            id: `${OWNER}.events.changed`,
            group: GROUP,
            title: "Observe run events",
            description: "Receive conversation run and tool events",
            locales: {
              zh: { title: "运行事件", description: "订阅会话运行和工具事件" },
            },
            effect: "observe",
            scope: "conversation",
            target: {
              kind: "service-event",
              contract: "pal.conversations.events",
              operation: "changed",
            },
          },
          {
            id: `${OWNER}.events.since`,
            group: GROUP,
            title: "Read recent run events",
            description: "Replay conversation events since a cursor",
            locales: {
              zh: {
                title: "运行事件回放",
                description: "读取游标之后的会话事件",
              },
            },
            effect: "read",
            scope: "conversation",
            target: {
              kind: "service-method",
              contract: "pal.conversations.events",
              operation: "since",
            },
          },
        ],
      },
    },
    provides: {
      [HISTORY]: { contract: "pal.conversations.history", apiVersion: 1 },
      [EVENTS]: { contract: "pal.conversations.events", apiVersion: 1 },
    },
  };
  const source: PluginSource = {
    manifest,
    async load() {
      return {
        async activate(context) {
          activeSignal = context.signal;
          const unsubscribe = conversations.onCreated(created);
          context.signal.addEventListener(
            "abort",
            () => {
              unsubscribe();
              if (activeSignal !== context.signal) return;
              activeSignal = undefined;
              retained.length = 0;
              listeners.clear();
              queue = Promise.resolve();
              // A reader holding a cursor from an earlier activation must resync.
              ++cursor;
            },
            { once: true },
          );
          return {
            services: {
              [HISTORY]: {
                contract: "pal.conversations.history",
                apiVersion: 1,
                methods: {
                  inheritedOrigins: {
                    requiredPermissions: ["pal.history.read"],
                    async call(input, context) {
                      const value = input as {
                        sessionId?: unknown;
                        text?: unknown;
                      };
                      if (
                        !context.projectId ||
                        !context.sessionId ||
                        value?.sessionId !== context.sessionId ||
                        typeof value.text !== "string" ||
                        !value.text ||
                        value.text.length > 4000
                      )
                        throw new Error(
                          "Bound conversation and inherited text required",
                        );
                      const current = await conversations.get(
                        context.sessionId as SessionId,
                      );
                      if (
                        !current ||
                        current.deletedAt ||
                        current.projectId !== context.projectId
                      )
                        throw new Error("Conversation unavailable");
                      const sessionIds = await inheritedConversationOrigins(
                        current,
                        value.text,
                        (id) => conversations.get(id),
                      );
                      context.signal.throwIfAborted();
                      return { sessionIds };
                    },
                  },
                  list: {
                    requiredPermissions: ["pal.history.read"],
                    async call(_input, context) {
                      if (!context.projectId)
                        throw new Error("Project scope required");
                      const items = await conversations.list(context.projectId);
                      context.signal.throwIfAborted();
                      return items
                        .filter((item) => !item.deletedAt)
                        .map(
                          ({
                            id,
                            title,
                            updatedAt,
                            run,
                            delegationSource,
                          }) => ({
                            id,
                            title,
                            updatedAt,
                            isAgent: !!delegationSource,
                            ...(delegationSource
                              ? {
                                  agentName: delegationSource.agentName,
                                  parentSessionId:
                                    delegationSource.parentSessionId,
                                }
                              : {}),
                            ...(run
                              ? {
                                  run: { status: run.status, phase: run.phase },
                                }
                              : {}),
                          }),
                        );
                    },
                  },
                  snapshot: {
                    requiredPermissions: ["pal.history.read"],
                    async call(
                      input,
                      context,
                    ): Promise<PluginConversationSnapshot> {
                      if (!context.projectId)
                        throw new Error("Project scope required");
                      const sessionId = (input as { sessionId?: unknown })
                        ?.sessionId;
                      if (typeof sessionId !== "string" || !sessionId)
                        throw new Error("sessionId required");
                      const conversation = await conversations.get(
                        sessionId as SessionId,
                      );
                      context.signal.throwIfAborted();
                      if (
                        !conversation ||
                        conversation.deletedAt ||
                        conversation.projectId !== context.projectId
                      )
                        throw new Error("Conversation unavailable");
                      const messages = conversation.messages
                        .filter((message) => message.role !== "system")
                        .slice(-200);
                      return {
                        cursor,
                        sessionId: conversation.id,
                        title: conversation.title,
                        updatedAt: conversation.updatedAt,
                        totalMessages: conversation.messages.length,
                        ...(conversation.run
                          ? {
                              run: {
                                status: conversation.run.status,
                                phase: conversation.run.phase,
                                startedAt: conversation.run.startedAt,
                                updatedAt: conversation.run.updatedAt,
                                ...(conversation.run.model
                                  ? { model: conversation.run.model }
                                  : {}),
                                ...(conversation.run.metrics
                                  ? { metrics: conversation.run.metrics }
                                  : {}),
                              },
                            }
                          : {}),
                        messages: messages.map((message) => ({
                          id: message.id,
                          role: message.role as "user" | "assistant" | "tool",
                          createdAt: message.createdAt,
                          text: message.content.slice(0, 4000),
                          ...(message.outcome
                            ? { outcome: message.outcome }
                            : {}),
                          ...(message.toolCallId
                            ? { toolCallId: message.toolCallId }
                            : {}),
                          ...(message.toolProvenance?.tool
                            ? { tool: message.toolProvenance.tool }
                            : {}),
                          ...(message.toolCalls
                            ? {
                                tools: message.toolCalls.map(
                                  ({ id, name }) => ({
                                    id,
                                    name,
                                  }),
                                ),
                              }
                            : {}),
                          ...(message.metrics
                            ? { metrics: message.metrics }
                            : {}),
                          ...(message.changes
                            ? { changes: message.changes }
                            : {}),
                        })),
                      };
                    },
                  },
                },
              },
              [EVENTS]: {
                contract: "pal.conversations.events",
                apiVersion: 1,
                methods: {
                  since: {
                    requiredPermissions: ["pal.runs.observe"],
                    async call(
                      input,
                      context,
                    ): Promise<PluginConversationEventsPage> {
                      if (!context.projectId)
                        throw new Error("Project scope required");
                      const after = (input as { cursor?: unknown })?.cursor;
                      if (
                        typeof after !== "number" ||
                        !Number.isSafeInteger(after) ||
                        after < 0
                      )
                        throw new Error("Valid cursor required");
                      const first = retained[0]?.cursor ?? cursor + 1;
                      return {
                        cursor,
                        reset: after < first - 1,
                        events: retained.filter(
                          (item) =>
                            item.cursor > after &&
                            item.projectId === context.projectId &&
                            (!context.sessionId ||
                              item.sessionId === context.sessionId),
                        ),
                      };
                    },
                  },
                },
                events: {
                  changed: {
                    requiredPermissions: ["pal.runs.observe"],
                    subscribe(emit, context) {
                      if (!context.projectId)
                        throw new Error("Project scope required");
                      const listener = (event: PluginConversationEvent) => {
                        if (
                          event.projectId === context.projectId &&
                          (!context.sessionId ||
                            event.sessionId === context.sessionId)
                        )
                          emit(event);
                      };
                      listeners.add(listener);
                      return () => listeners.delete(listener);
                    },
                  },
                },
              },
            },
          };
        },
      };
    },
  };
  return { source, publishRunEvent };
}
