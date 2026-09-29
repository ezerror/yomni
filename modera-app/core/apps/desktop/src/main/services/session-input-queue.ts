import { randomUUID } from "node:crypto";
import type {
  ChatMessage,
  RunEvent,
  RunId,
  SessionId,
} from "@modera/contracts";
import type { ConversationService } from "./conversation-service";
import type { RunInputService } from "./run-input-service";
import { HostError } from "../infrastructure/host-error";

export interface QueueRun {
  readonly sessionId: SessionId;
  readonly projectId: string;
  readonly profileId: string;
  readonly model: string;
  readonly external: boolean;
  readonly controller: AbortController;
  acceptingInput: boolean;
}

export interface EnqueueInput {
  readonly runId: RunId;
  readonly sessionId: SessionId;
  readonly projectId: string;
  readonly content: string;
  readonly attachmentIds?: readonly string[];
  readonly timing?: "after-turn" | "steer";
}

/** Session-owned pending input policy; RunService remains responsible for execution. */
export class SessionInputQueue {
  constructor(
    private readonly conversations: ConversationService,
    private readonly inputs: RunInputService,
    private readonly active: (runId: RunId) => QueueRun | undefined,
    private readonly publish: (event: RunEvent) => Promise<void>,
    private readonly emit: (event: RunEvent) => void,
  ) {}

  async enqueue(input: EnqueueInput): Promise<void> {
    const active = this.active(input.runId);
    const content = input.content.trim();
    if (
      !active ||
      active.sessionId !== input.sessionId ||
      active.projectId !== input.projectId ||
      (!content && !input.attachmentIds?.length) ||
      content.length > 100_000
    )
      throw new HostError(
        "INVALID_STATE",
        "session-input-queue",
        "无效的追加指令",
        false,
      );
    const attachments = await this.inputs.prepareQueued(
      active.profileId,
      active.model,
      input.attachmentIds,
    );
    if (input.timing === "steer" && active.external)
      throw new HostError(
        "INVALID_STATE",
        "session-input-queue",
        "当前 Agent 连接不支持运行中调整方向，可使用排队",
        false,
      );
    await this.conversations.queueInput(
      input.sessionId,
      input.projectId,
      {
        id: randomUUID(),
        role: "user",
        content,
        createdAt: new Date().toISOString(),
        ...(attachments.length ? { attachments } : {}),
        queueTiming: input.timing === "steer" ? "steer" : "after-turn",
      },
      () =>
        this.active(input.runId) === active &&
        active.acceptingInput &&
        !active.controller.signal.aborted,
    );
    await this.publish({
      type: "run.input.queued",
      sessionId: input.sessionId,
      runId: input.runId,
    });
  }

  async steer(
    input: Pick<EnqueueInput, "runId" | "sessionId" | "projectId"> & {
      messageId: string;
    },
  ): Promise<void> {
    const active = this.active(input.runId);
    if (
      !active ||
      active.sessionId !== input.sessionId ||
      active.projectId !== input.projectId ||
      !active.acceptingInput ||
      active.controller.signal.aborted
    )
      throw new HostError(
        "INVALID_STATE",
        "session-input-queue",
        "当前任务已结束，无法调整方向",
        false,
      );
    if (active.external)
      throw new HostError(
        "INVALID_STATE",
        "session-input-queue",
        "当前 Agent 连接不支持运行中调整方向，可使用排队",
        false,
      );
    await this.conversations.changeQueuedInput(
      input.sessionId,
      input.projectId,
      input.messageId,
      { steer: true },
    );
    await this.publish({
      type: "run.queue.changed",
      sessionId: input.sessionId,
      runId: input.runId,
    });
  }

  next(sessionId: SessionId): Promise<ChatMessage | undefined> {
    return this.conversations
      .readPendingInputs(sessionId, () => {}, true, 1)
      .then((inputs) => inputs[0]);
  }

  steers(sessionId: SessionId): Promise<readonly ChatMessage[]> {
    return this.conversations.readPendingInputs(
      sessionId,
      () => {},
      true,
      Number.POSITIVE_INFINITY,
      "steer",
    );
  }

  async hasPending(sessionId: SessionId): Promise<boolean> {
    return (
      (await this.conversations.readPendingInputs(sessionId, () => {}, false))
        .length > 0
    );
  }

  claim(
    sessionId: SessionId,
    projectId: string,
    messageId: string,
  ): Promise<ChatMessage> {
    return this.conversations.claimQueuedInput(sessionId, projectId, messageId);
  }

  release(sessionId: SessionId, messageId: string): Promise<void> {
    return this.conversations.releaseQueuedInput(sessionId, messageId);
  }

  async recordFailure(
    input: Pick<EnqueueInput, "sessionId" | "projectId">,
    messageId: string,
    error: unknown,
  ): Promise<void> {
    try {
      await this.conversations.markQueuedInputFailed(
        input.sessionId,
        input.projectId,
        messageId,
        error instanceof Error ? error.message : String(error),
      );
      const conversation = await this.conversations.get(input.sessionId);
      if (conversation?.run)
        this.emit({
          type: "run.queue.changed",
          sessionId: input.sessionId,
          runId: conversation.run.runId,
        });
    } catch (failure) {
      console.warn("[Queue failure checkpoint]", failure);
    }
  }
}
