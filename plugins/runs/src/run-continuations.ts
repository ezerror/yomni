import { resumableRun, type ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import type { StartRunInput, StartedRun } from "./domain";
import type { ContinuationOffers, Offer, Target } from "./continuation-offers";
import { HostError } from "./host-error";

type ContinuationTarget = Target & { runId: string };
type Current = Pick<ConversationWorkflowSnapshot, "id" | "projectId" | "run" | "toolExecution" | "goal">;

export class RunContinuations {
  constructor(
    private readonly offers: ContinuationOffers,
    private readonly current: (target: Target) => Promise<Current | null | undefined>,
    private readonly failed: (cause: unknown, session: string) => void,
  ) {}

  private async interruption(target: ContinuationTarget) {
    const chat = await this.current(target);
    const run = resumableRun(chat);
    if (!chat || chat.id !== target.sessionId || chat.projectId !== target.projectId || !run || run.runId !== target.runId) return;
    return { ...target, startedAt: run.startedAt };
  }

  async offer(target: ContinuationTarget): Promise<Offer> {
    const marker = await this.interruption(target);
    if (!marker) return { runId: target.runId, state: "hidden", witness: "" };
    return this.offers.observe(marker);
  }

  async dismiss(target: ContinuationTarget & { witness: string }) {
    if (!await this.interruption(target)) return { dismissed: false, unconfirmed: false };
    const result = this.offers.dismiss([target]);
    return { dismissed: result.count === 1, unconfirmed: result.abandoned[0]?.unconfirmed === true };
  }

  async start(
    input: StartRunInput, launch: () => Promise<StartedRun>, signal?: AbortSignal,
  ): Promise<StartedRun> {
    const target = { sessionId: input.sessionId, projectId: input.projectId };
    if (!input.resumeRunId) {
      // A stale hint must not prevent an unrelated ordinary message. The
      // submission reservation is independent and must still succeed first.
      let witness: string | undefined;
      try { witness = this.offers.witness(target); }
      catch (error) { this.failed(error, target.sessionId); }
      const receipt = await launch();
      if (witness) {
        try { this.offers.supersede(target, witness); }
        catch (error) { this.failed(error, target.sessionId); }
      }
      return receipt;
    }
    const marker = await this.interruption({ ...target, runId: input.resumeRunId });
    const reservation = marker && this.offers.begin(marker);
    if (!reservation)
      throw new HostError("CONFLICT", "continuation", "Check the latest turn before continuing.", false);
    let result: Parameters<ContinuationOffers["settle"]>[1] = "pending";
    try {
      signal?.throwIfAborted();
      result = "unconfirmed";
      const receipt = await launch();
      result = "completed";
      return receipt;
    } catch (error) {
      // Only a definite pre-dispatch refusal permits an ordinary retry.
      if (error instanceof HostError && [
        "CONFLICT", "ATTACHMENT_UNAVAILABLE", "UNSUPPORTED_ATTACHMENT",
        "MODEL_UNAVAILABLE", "VISION_UNAVAILABLE",
      ].includes(error.code)) result = "refused";
      throw error;
    } finally {
      try { this.offers.settle(reservation, result); }
      catch (error) { this.failed(error, target.sessionId); }
    }
  }
}
