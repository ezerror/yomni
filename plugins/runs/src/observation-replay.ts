import type { ModelSelection, RunId, SessionId } from "./domain";
import { readJson, writeJson } from "./atomic-json";
import { z } from "zod";

const identifier = z.string().min(1).max(200);
const ticketSchema = z
  .object({
    runId: identifier,
    sessionId: identifier,
    projectId: identifier.optional(),
    startMessageId: identifier,
    endMessageId: identifier,
    selection: z
      .object({
        harness: identifier.optional(),
        profileId: identifier,
        model: identifier,
        reasoningEffort: z.enum([
          "none",
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh",
          "max",
          "ultra",
          "default",
        ]),
      })
      .strict(),
    createdAt: z.number().int().nonnegative().safe(),
    nextAt: z.number().int().nonnegative().safe(),
    attempts: z.number().int().nonnegative().safe(),
  })
  .strict();

/** Metadata only: evidence is re-read from the authoritative conversation. */
export interface ObservationTicket {
  runId: RunId;
  sessionId: SessionId;
  projectId?: string | undefined;
  startMessageId: string;
  endMessageId: string;
  selection: ModelSelection;
  createdAt: number;
  nextAt: number;
  attempts: number;
}

export class ObservationReplay {
  private tickets: ObservationTicket[] = [];
  private queue = Promise.resolve();
  private pumping = false;
  private pumpingTask: Promise<void> | undefined;
  private stopped = false;
  private initialized = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private nextWake: number | undefined;
  private notify(): void {
    try {
      this.scheduleChanged(
        this.tickets.map((ticket) => ({
          ...(ticket.projectId ? { projectId: ticket.projectId } : {}),
          queuedAt: ticket.createdAt,
          ...(this.nextWake === undefined
            ? {}
            : { checkAt: Math.max(this.nextWake, ticket.nextAt) }),
        })),
      );
    } catch {
      /* presentation only */
    }
  }
  private readonly controller = new AbortController();
  constructor(
    private readonly path: string,
    private readonly deliver: (
      ticket: ObservationTicket,
      signal: AbortSignal,
    ) => Promise<"done" | "retry" | "drop">,
    private readonly persist: typeof writeJson = writeJson,
    private readonly reconcile: () => Promise<void> = async () => {},
    private readonly scheduleChanged: (
      items: readonly {
        projectId?: string | undefined;
        queuedAt: number;
        checkAt?: number;
      }[],
    ) => void = () => {},
  ) {}
  async initialize(): Promise<void> {
    if (this.initialized || this.stopped)
      throw new Error("Observation replay already initialized or stopped");
    try {
      const parsed = z
        .array(ticketSchema)
        .safeParse(await readJson<unknown>(this.path, []));
      if (
        !parsed.success ||
        new Set(parsed.data.map((ticket) => ticket.runId)).size !==
          parsed.data.length
      )
        throw new Error("Invalid observation replay store");
      this.tickets = parsed.data as ObservationTicket[];
      this.initialized = true;
    } catch (error) {
      this.stopped = true;
      throw error;
    }
  }
  private mutate(action: () => void): Promise<void> {
    const operation = this.queue.then(async () => {
      const before = structuredClone(this.tickets);
      try {
        action();
        await this.persist(this.path, this.tickets);
        this.notify();
      } catch (error) {
        this.tickets = before;
        throw error;
      }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  enqueue(
    ticket: Omit<ObservationTicket, "createdAt" | "nextAt" | "attempts">,
  ): Promise<void> {
    return this.mutate(() => {
      if (this.stopped || !this.initialized)
        throw new Error("Observation replay unavailable");
      const parsed = ticketSchema.safeParse({
        ...ticket,
        createdAt: Date.now(),
        nextAt: 0,
        attempts: 0,
      });
      if (!parsed.success) throw new Error("Invalid observation replay ticket");
      if (!this.tickets.some((item) => item.runId === ticket.runId))
        this.tickets.push(parsed.data as ObservationTicket);
    });
  }
  start(): void {
    if (this.stopped || !this.initialized || this.timer) return;
    const wake = () => {
      this.timer = undefined;
      this.nextWake = undefined;
      this.notify();
      void this.pump()
        .catch((error) => console.warn("[Observation replay]", error))
        .finally(() => {
          if (!this.stopped) {
            this.nextWake = Date.now() + 60_000;
            this.timer = setTimeout(wake, 60_000);
            this.timer.unref();
            this.notify();
          }
        });
    };
    this.timer = setTimeout(wake, 1000);
    this.nextWake = Date.now() + 1000;
    this.notify();
    this.timer.unref();
  }
  pump(now = Date.now()): Promise<void> {
    if (this.pumpingTask) return this.pumpingTask;
    const task = this.pumpOnce(now).finally(() => {
      if (this.pumpingTask === task) this.pumpingTask = undefined;
    });
    this.pumpingTask = task;
    return task;
  }
  private async pumpOnce(now: number): Promise<void> {
    if (this.stopped || !this.initialized || this.pumping) return;
    this.pumping = true;
    try {
      await this.reconcile();
      for (const ticket of this.tickets
        .filter((item) => item.nextAt <= now)
        .slice(0, 8)) {
        if (this.stopped) return;
        let outcome: "done" | "retry" | "drop" = "retry";
        try {
          outcome = await this.deliver(ticket, this.controller.signal);
        } catch {
          /* durable retry */
        }
        if (this.stopped) return;
        await this.mutate(() => {
          if (outcome !== "retry")
            this.tickets = this.tickets.filter(
              (item) => item.runId !== ticket.runId,
            );
          else {
            const current = this.tickets.find(
              (item) => item.runId === ticket.runId,
            );
            if (current) {
              current.attempts++;
              current.nextAt =
                now +
                Math.min(
                  3600_000,
                  60_000 * 2 ** Math.min(current.attempts - 1, 6),
                );
            }
          }
        });
      }
    } finally {
      this.pumping = false;
    }
  }
  async close(): Promise<void> {
    this.stopped = true;
    this.scheduleChanged([]);
    clearTimeout(this.timer);
    this.controller.abort();
    await this.pumpingTask;
    await this.queue;
  }
}
