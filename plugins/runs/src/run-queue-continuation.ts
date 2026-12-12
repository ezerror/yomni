import type { ChatMessage, StartRunInput, StartedRun } from "./domain";
import type { ConversationService } from "./conversation-service";
import type { RunRegistry } from "./run-registry";
import type { SessionInputQueue } from "./session-input-queue";
import { HostError } from "./host-error";

type QueuedStartInput = Omit<StartRunInput, "content" | "attachmentIds">;

/** Starts at most one queued turn while retaining the session reservation. */
export class RunQueueContinuation {
  constructor(
    private readonly conversations: Pick<ConversationService, "get">,
    private readonly queue: Pick<
      SessionInputQueue,
      "next" | "recordFailure" | "release"
    >,
    private readonly registry: Pick<
      RunRegistry,
      "hasActiveSession" | "reserve" | "release"
    >,
    private readonly start: (
      input: StartRunInput,
      queued: ChatMessage,
      token: symbol,
    ) => Promise<StartedRun>,
  ) {}

  retry(input: QueuedStartInput): Promise<StartedRun> {
    return this.advance(input, true).then((result) => {
      if (!result) throw new Error("No queued input remaining");
      return result;
    });
  }

  async continue(input: QueuedStartInput): Promise<void> {
    try {
      await this.advance(input, false);
    } catch (error) {
      console.warn("[Queued input]", error);
    }
  }

  private async advance(
    input: QueuedStartInput,
    required: boolean,
  ): Promise<StartedRun | undefined> {
    const busy = "当前对话已有任务正在运行或启动";
    if (this.registry.hasActiveSession(input.sessionId)) {
      if (required) throw new HostError("CONFLICT", "run", busy, true);
      return undefined;
    }
    const token = this.registry.reserve(
      input.sessionId,
      required ? "retry queued input" : "queued turn",
    );
    if (!token) {
      if (required) throw new HostError("CONFLICT", "run", busy, true);
      return undefined;
    }
    let claimedId: string | undefined;
    try {
      if (required) {
        const conversation = await this.conversations.get(input.sessionId);
        if (!conversation || conversation.projectId !== input.projectId)
          throw new Error("Conversation unavailable");
      }
      const queued = await this.queue.next(input.sessionId);
      if (!queued) {
        if (required) throw new Error("No queued input remaining");
        return undefined;
      }
      claimedId = queued.id;
      if (!required && queued.queueFailure?.retryOnly) return undefined;
      // A queued message starts a fresh turn, even after resuming a guest reply.
      const { turnExecutor: _guest, resumeRunId: _resume, ...next } = input;
      return await this.start(
        {
          ...next,
          selection: (queued.queueTiming !== "steer" && queued.queueSelection) || input.selection,
          content: queued.content,
          attachmentIds: queued.attachments?.map((file) => file.id) ?? [],
        },
        queued,
        token,
      );
    } catch (error) {
      if (claimedId) await this.queue.recordFailure(input, claimedId, error);
      throw error;
    } finally {
      try {
        if (claimedId)
          await this.queue
            .release(input.sessionId, claimedId)
            .catch((error) => {
              console.warn("[Queued input] claim cleanup unavailable", error);
            });
      } finally {
        this.registry.release(input.sessionId, token);
      }
    }
  }
}
