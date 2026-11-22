import type { ChatMessage, StartRunInput, StartedRun } from "./domain";
import type { ConversationService } from "./conversation-service";
import type { RunRegistry } from "./run-registry";
import type { SessionInputQueue } from "./session-input-queue";
import { HostError } from "./host-error";

type InterruptInput = Omit<StartRunInput, "content" | "attachmentIds"> & {
  readonly messageId: string;
};

/** Reserves a session across cancellation, queue claim, and replacement startup. */
export class RunQueuedInterruption {
  constructor(
    private readonly conversations: Pick<ConversationService, "get">,
    private readonly queue: Pick<
      SessionInputQueue,
      "claim" | "recordFailure" | "release"
    >,
    private readonly registry: Pick<
      RunRegistry,
      "reserve" | "release" | "getForSession" | "execution"
    >,
    private readonly start: (
      input: StartRunInput,
      queued: ChatMessage,
      token: symbol,
    ) => Promise<StartedRun>,
  ) {}

  async execute(input: InterruptInput): Promise<StartedRun> {
    const token = this.registry.reserve(
      input.sessionId,
      "interrupt with queued message",
    );
    if (!token)
      throw new HostError("CONFLICT", "run", "当前对话已有任务正在启动", true);
    let claimed = false;
    try {
      const conversation = await this.conversations.get(input.sessionId);
      if (
        !conversation ||
        conversation.projectId !== input.projectId ||
        !conversation.pendingInputs?.some((item) => item.id === input.messageId)
      )
        throw new Error("Queued input unavailable");

      const active = this.registry.getForSession(input.sessionId);
      if (active) {
        const execution = this.registry.execution(active[0]);
        if (!execution)
          throw new Error("Task is still starting; retry shortly");
        active[1].acceptingInput = false;
        active[1].controller.abort();
        await this.waitForStop(execution);
      }

      const queued = await this.queue.claim(
        input.sessionId,
        input.projectId,
        input.messageId,
      );
      claimed = true;
      return await this.start(
        {
          ...input,
          selection: (queued.queueTiming !== "steer" && queued.queueSelection) || input.selection,
          content: queued.content,
          attachmentIds: queued.attachments?.map((file) => file.id) ?? [],
        },
        queued,
        token,
      );
    } catch (error) {
      if (claimed)
        await this.queue.recordFailure(input, input.messageId, error);
      throw error;
    } finally {
      try {
        if (claimed)
          await this.queue
            .release(input.sessionId, input.messageId)
            .catch((error) => {
              console.warn(
                "[Queued interruption] claim cleanup unavailable",
                error,
              );
            });
      } finally {
        this.registry.release(input.sessionId, token);
      }
    }
  }

  private async waitForStop(execution: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        execution,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  "Current task has not stopped; queued message preserved",
                ),
              ),
            30000,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
