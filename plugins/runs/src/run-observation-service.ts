import { randomUUID } from "node:crypto";
import type {
  CompletedRunObservation,
  ModelAdapter,
  ModelSelection,
  ObservationGenerator,
  RunId,
  SessionId,
  StartRunInput,
  ToolContext,
} from "./domain";
import { buildRunObservation } from "./run-observation";
import { ObservationReplay } from "./observation-replay";
import { observationGenerator } from "./observation-generation";
import type { ConversationService } from "./conversation-service";
import type { ModelProfileService } from "./model-profile-service";

type Observer = (
  event: CompletedRunObservation,
  generate: ObservationGenerator,
  signal?: AbortSignal,
) => Promise<void | "done" | "retry">;
type ManualDelivery = (
  event: CompletedRunObservation,
  generate: ObservationGenerator,
  signal: AbortSignal,
) => Promise<"done" | "retry">;
type ResolvedProfile = Awaited<ReturnType<ModelProfileService["resolve"]>>;
type AdapterFactory = (
  profile: ResolvedProfile,
  input: StartRunInput,
) => ModelAdapter;

/** Owns manual observations and durable replay; run execution only supplies busy state. */
export class RunObservationService {
  private readonly controllers = new Map<
    string,
    { sessionId: string; controller: AbortController }
  >();
  private readonly manual = new Set<string>();
  private replay: ObservationReplay | undefined;
  schedule?: (
    items: readonly {
      projectId?: string | undefined;
      queuedAt: number;
      checkAt?: number;
    }[],
  ) => void;

  constructor(
    private readonly conversations: ConversationService,
    private readonly models: ModelProfileService,
    private readonly createAdapter: AdapterFactory,
    private readonly isSessionActive: (sessionId: string) => boolean,
    private readonly observeRun?: Observer,
  ) {}

  async request(
    owner: string,
    context: ToolContext,
    selection: ModelSelection,
    deliver: ManualDelivery,
  ): Promise<void> {
    context.signal.throwIfAborted();
    const key = JSON.stringify([owner, context.sessionId]);
    if (this.manual.has(key)) throw new Error("Extraction already running");
    if (this.isSessionActive(context.sessionId))
      throw new Error("Wait for the current reply to finish");
    this.manual.add(key);
    const controller = new AbortController();
    const runId = randomUUID() as RunId;
    this.controllers.set(runId, { sessionId: context.sessionId, controller });
    const signal = AbortSignal.any([
      context.signal,
      controller.signal,
      AbortSignal.timeout(90_000),
    ]);
    try {
      const conversation = await this.conversations.get(
        context.sessionId as SessionId,
      );
      if (
        !conversation ||
        conversation.deletedAt ||
        conversation.projectId !== context.projectId
      )
        throw new Error("Conversation unavailable");
      const messages = conversation.messages.slice(-12);
      const first = messages.find((message) => message.role === "user");
      if (!first) throw new Error("No conversation content to extract");
      const event = buildRunObservation(
        {
          ...(conversation.projectId
            ? { projectId: conversation.projectId }
            : {}),
          sessionId: conversation.id,
          runId: `manual:${messages.at(-1)!.id}`,
          profileId: selection.profileId,
          reasoningEffort: selection.reasoningEffort,
        },
        messages,
        first.id,
      );
      if (!event) throw new Error("No conversation content to extract");
      const profile = await this.models.resolve(selection.profileId);
      const input: StartRunInput = {
        ...(conversation.projectId
          ? { projectId: conversation.projectId }
          : {}),
        sessionId: conversation.id,
        selection,
        content: "",
      };
      signal.throwIfAborted();
      const outcome = await deliver(
        { ...event, profileName: profile.name, trigger: "manual" },
        observationGenerator(
          this.createAdapter(profile, input),
          {
            sessionId: conversation.id,
            runId,
            ...(conversation.projectId
              ? { projectId: conversation.projectId }
              : {}),
          },
          signal,
        ),
        signal,
      );
      if (outcome !== "done")
        throw new Error("Extraction incomplete; try again later");
    } finally {
      controller.abort();
      this.controllers.delete(runId);
      this.manual.delete(key);
    }
  }

  async initializeReplay(path: string): Promise<void> {
    if (!this.observeRun) return;
    this.replay = new ObservationReplay(
      path,
      async (ticket, shutdown) => {
        const controller = new AbortController();
        this.controllers.set(ticket.runId, {
          sessionId: ticket.sessionId,
          controller,
        });
        const sourceSignal = AbortSignal.any([controller.signal, shutdown]);
        try {
          const discard = async () => {
            await this.conversations.acknowledgeObservation(
              ticket.sessionId,
              ticket.projectId,
              ticket.runId,
            );
            return "drop" as const;
          };
          const conversation = await this.conversations.get(ticket.sessionId);
          if (!conversation || conversation.projectId !== ticket.projectId)
            return discard();
          if (this.isSessionActive(ticket.sessionId)) return "retry";
          const end = conversation.messages.findIndex(
            (message) => message.id === ticket.endMessageId,
          );
          if (end < 0) return discard();
          const observation = buildRunObservation(
            {
              ...ticket,
              profileId: ticket.selection.profileId,
              reasoningEffort: ticket.selection.reasoningEffort,
            },
            conversation.messages.slice(0, end + 1),
            ticket.startMessageId,
          );
          if (!observation) return discard();
          const profile = await this.models.resolve(ticket.selection.profileId);
          const input: StartRunInput = {
            ...(ticket.projectId ? { projectId: ticket.projectId } : {}),
            sessionId: ticket.sessionId,
            selection: ticket.selection,
            content: "",
          };
          const outcome =
            (await this.observeRun!(
              { ...observation, profileName: profile.name },
              observationGenerator(
                this.createAdapter(profile, input),
                {
                  sessionId: ticket.sessionId,
                  runId: ticket.runId,
                  ...(ticket.projectId ? { projectId: ticket.projectId } : {}),
                },
                sourceSignal,
              ),
              sourceSignal,
            )) ?? "done";
          if (outcome === "done")
            await this.conversations.acknowledgeObservation(
              ticket.sessionId,
              ticket.projectId,
              ticket.runId,
            );
          return outcome;
        } finally {
          this.controllers.delete(ticket.runId);
        }
      },
      undefined,
      async () => {
        for (const intent of await this.conversations.pendingObservationIntents())
          await this.replay!.enqueue(intent);
      },
      (items) => this.schedule?.(items),
    );
    try {
      await this.replay.initialize();
      this.replay.start();
    } catch (error) {
      await this.replay.close();
      this.replay = undefined;
      throw error;
    }
  }

  async enqueue(
    intent: Parameters<ObservationReplay["enqueue"]>[0],
  ): Promise<void> {
    await this.replay?.enqueue(intent);
  }

  get enabled(): boolean {
    return !!this.replay;
  }

  cancelSession(sessionId: SessionId): void {
    for (const observation of this.controllers.values()) {
      if (observation.sessionId === sessionId) observation.controller.abort();
    }
  }

  async close(): Promise<void> {
    for (const { controller } of this.controllers.values()) controller.abort();
    await this.replay?.close();
  }
}
