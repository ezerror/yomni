import {
  SCHEDULE_CHAT_MESSAGE_PERMISSION,
  SCHEDULED_CHAT_MESSAGES,
  type ScheduleChatMessageInput,
  type ConversationRunStart,
  type SubmittedRunStatus,
} from "@yomni/contracts";
import type {
  PluginContext,
  PluginService,
  ServiceCallContext,
  ServiceCallScope,
} from "@yomni/contracts/plugin";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import type { RunSchedulingOperations } from "@yomni/contracts/run-execution";
import { type ScheduledJob, type ScheduleStore } from "./store";
import { scheduleFields } from "./editor";

export const SCHEDULED_MESSAGES_SERVICE = "yomni.scheduler.messages";

function invocationScope(
  projectId: string | undefined,
  sessionId: string | undefined,
  signal: AbortSignal,
): ServiceCallScope {
  return {
    ...(projectId ? { projectId } : {}),
    ...(sessionId ? { sessionId } : {}),
    signal,
  };
}

export class ScheduledMessages {
  constructor(
    private readonly host: PluginContext,
    private readonly store: ScheduleStore,
    private readonly scheduling: RunSchedulingOperations,
  ) {}

  private workflow(scope: ServiceCallScope) {
    const query = this.host.services?.workflowQuery;
    const write = this.host.services?.workflowWrite;
    if (!query || !write)
      throw new Error("Enable conversation workflow to schedule messages");
    return conversationWorkflowClient({ query, write }, scope);
  }

  service(): PluginService {
    return {
      ...SCHEDULED_CHAT_MESSAGES,
      methods: {
        create: {
          requiredPermissions: [SCHEDULE_CHAT_MESSAGE_PERMISSION],
          call: async (raw, context) => {
            assertServiceCallPermissions(context, [
              SCHEDULE_CHAT_MESSAGE_PERMISSION,
            ]);
            const receipt = await this.create(raw, context);
            this.host.invalidateUi?.();
            return receipt;
          },
        },
      },
    };
  }

  async create(raw: unknown, context: ServiceCallContext) {
    if (
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      Object.keys(raw).some(
        (key) => !["id", "content", "at", "selection"].includes(key),
      )
    )
      throw new Error("Schedule a plain-text message from the current chat");
    const input = raw as ScheduleChatMessageInput;
    if (
      typeof input.id !== "string" ||
      !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(input.id) ||
      typeof input.content !== "string" ||
      !input.content.trim() ||
      input.content.length > 100000
    )
      throw new Error("Schedule a plain-text message from the current chat");
    if (!this.host.services?.conversationRuns)
      throw new Error("Enable conversation runs to schedule messages");
    const scope = invocationScope(
      context.projectId,
      context.sessionId,
      context.signal,
    );
    const workflow = this.workflow(scope);
    if (context.sessionId) {
      const conversation = await workflow.get(
        context.sessionId as import("@yomni/contracts").SessionId,
      );
      if (
        !conversation ||
        conversation.projectId !== context.projectId ||
        conversation.deletedAt ||
        conversation.archived ||
        conversation.scheduledSource ||
        conversation.delegateExecution ||
        conversation.delegationSource ||
        conversation.sideConversation?.persistence === "temporary"
      )
        throw new Error(
          "The current conversation is unavailable for scheduled messages",
        );
    }
    const target = await this.scheduling.target(
      context.projectId,
      context.sessionId ?? "",
      input.selection,
    );
    const title = input.content
      .trim()
      .split(/\r?\n/, 1)[0]!
      .trim()
      .slice(0, 200);
    return this.store.update((jobs) => {
      context.signal.throwIfAborted();
      const existing = jobs.find((job) => job.id === input.id);
      if (existing) {
        if (
          !existing.chatMessage ||
          existing.chatMessage.owner !== context.caller ||
          existing.target.projectId !== target.projectId ||
          existing.chatMessage.originalSessionId !== target.sessionId ||
          existing.prompt !== input.content.trim() ||
          existing.chatMessage.requestedAt !== input.at ||
          JSON.stringify(existing.target.selection) !==
            JSON.stringify(target.selection)
        )
          throw new Error(
            "Scheduled message identity was reused with different input",
          );
        return { id: existing.id };
      }
      if (jobs.length >= 200) throw new Error("Schedule limit reached");
      const fields = scheduleFields({
        title,
        prompt: input.content,
        at: input.at,
      });
      const job: ScheduledJob = {
        id: input.id,
        title: fields.title,
        prompt: fields.prompt,
        nextAt: fields.nextAt,
        target,
        status: "active",
        history: [],
        chatMessage: {
          originalSessionId: target.sessionId,
          owner: context.caller,
          requestedAt: input.at,
        },
      };
      jobs.push(job);
      return { id: job.id };
    });
  }

  async start(job: ScheduledJob, signal: AbortSignal) {
    const handle = this.host.services?.conversationRuns;
    if (!handle)
      throw new Error(
        "Enable conversation runs to dispatch scheduled messages",
      );
    const { projectId, selection } = job.target;
    let sessionId = job.target.sessionId;
    if (!sessionId) {
      const scope = invocationScope(projectId, undefined, signal);
      sessionId = (await this.workflow(scope).create(projectId)).id;
      job.target = { ...job.target, sessionId };
      await this.store.update((jobs) => {
        const current = jobs.find((item) => item.id === job.id);
        if (!current || current.status !== "dispatching")
          throw new Error("Schedule changed before dispatch");
        current.target = job.target;
      });
    }
    const scope = invocationScope(projectId, sessionId, signal);
    const conversation = await this.workflow(scope).get(
      sessionId as import("@yomni/contracts").SessionId,
    );
    if (
      !conversation ||
      conversation.projectId !== projectId ||
      conversation.deletedAt ||
      conversation.archived
    )
      throw new Error("The scheduled conversation is unavailable");
    const input: ConversationRunStart = {
      sessionId,
      content: job.prompt,
      selection,
      idempotencyKey: job.id,
    };
    return handle.call("start", input, scope) as Promise<{ runId: string }>;
  }

  status(job: ScheduledJob, signal: AbortSignal) {
    const handle = this.host.services?.conversationRuns;
    if (!handle || !job.runId)
      return Promise.resolve({ busy: false, outcome: "unknown" } as const);
    const { projectId, sessionId } = job.target;
    return handle.call(
      "status",
      { sessionId, runId: job.runId },
      invocationScope(projectId, sessionId, signal),
    ) as Promise<SubmittedRunStatus>;
  }
}
