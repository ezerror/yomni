import { randomUUID } from "node:crypto";
import type { ObservationGenerator } from "./domain";
import type { ServiceCallContext } from "@anypal/contracts/plugin";
import type {
  RunObservationGenerationInput,
  RunObservationGenerationResult,
} from "@anypal/contracts/run-execution";

/** A delivery-scoped model capability, usable only by the real observer until revoked. */
export class ObservationBudgets {
  private readonly tickets = new Map<
    string,
    {
      owner: string;
      scope: { projectId?: string | undefined; sessionId: string };
      signal: AbortSignal;
      controller: AbortController;
      generate: ObservationGenerator;
    }
  >();
  open(
    owner: string,
    scope: { projectId?: string | undefined; sessionId: string },
    signal: AbortSignal,
    generate: ObservationGenerator,
  ): { token: string; close(): void } {
    const token = randomUUID();
    const controller = new AbortController();
    const ticket = {
      owner,
      scope: { ...scope },
      signal: AbortSignal.any([signal, controller.signal]),
      controller,
      generate,
    };
    this.tickets.set(token, ticket);
    return {
      token,
      close: () => {
        if (this.tickets.get(token) === ticket) this.tickets.delete(token);
        controller.abort();
      },
    };
  }
  async generate(
    input: RunObservationGenerationInput,
    context: ServiceCallContext,
  ): Promise<RunObservationGenerationResult> {
    const ticket = this.tickets.get(input.token);
    const caller = context.callerAuthority;
    if (
      !ticket ||
      !caller ||
      caller.pluginId !== ticket.owner ||
      context.caller !== ticket.owner ||
      !caller.available() ||
      !caller.grantedPermissions.includes("pal.models.generate")
    )
      throw new Error(
        "Request a new observation from the current enabled observer before generating text",
      );
    if (
      context.projectId !== ticket.scope.projectId ||
      context.sessionId !== ticket.scope.sessionId
    )
      throw new Error(
        "Use the conversation scope supplied with this observation",
      );
    ticket.signal.throwIfAborted();
    context.signal.throwIfAborted();
    if (typeof input.instructions !== "string")
      throw new Error("Invalid observation instructions");
    let usage: RunObservationGenerationResult["usage"];
    const signal = AbortSignal.any([
      ticket.signal,
      context.signal,
      caller.signal,
    ]);
    const text = await ticket.generate(input.instructions, signal, (value) => {
      usage = value;
    });
    signal.throwIfAborted();
    return { text, ...(usage ? { usage } : {}) };
  }
  close(): void {
    for (const ticket of this.tickets.values()) ticket.controller.abort();
    this.tickets.clear();
  }
}
