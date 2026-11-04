import { expect, it, vi } from "vitest";
import type {
  PluginManifest,
  RunId,
  SessionEvent,
  SessionId,
} from "@anypal/contracts";
import { PluginRuntime } from "../../../packages/plugin-host/src/index";
import { SessionEventJournal } from "@anypal/plugin-sdk/session-event-journal";
import { FinalizationGateway } from "../src/finalization-gateway";
import { RunEventPublisher } from "../src/run-event-publisher";

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open: () => open() };
}

async function fixture(inFlight: boolean) {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  const entered = gate();
  const release = gate();
  const writing = gate();
  const stored: SessionEvent[] = [];
  const attempts: { completion: boolean; events: readonly SessionEvent[] }[] =
    [];
  let finalizationError: unknown;
  let publisher!: RunEventPublisher;
  let journal!: SessionEventJournal;
  const base = {
    version: "1.0.0",
    apiVersion: 1 as const,
    main: "fixture.js",
    permissions: [],
    declarations: {},
  };
  const contract = { contract: "example.journal", apiVersion: 1 };
  const provider: PluginManifest = {
    ...base,
    id: "example.journal",
    name: "Journal",
    provides: { "example.journal.data": contract },
  };
  const consumer: PluginManifest = {
    ...base,
    id: "example.runs",
    name: "Runs",
    consumes: { journal: { ...contract, autoBind: true } },
  };
  runtime.add({
    manifest: provider,
    load: async () => ({
      activate: async () => ({
        services: {
          "example.journal.data": {
            ...contract,
            methods: {
              list: { call: async () => stored },
              appendBatch: {
                call: async (input, context) => {
                  const events = (input as { events: readonly SessionEvent[] })
                    .events;
                  attempts.push({ completion: !!context.finalization, events });
                  // Real append protocol: an identical retry keeps its original identities.
                  for (const event of events) {
                    if (stored[event.seq - 1]?.hash === event.hash) continue;
                    stored.push(event);
                  }
                  if (inFlight && attempts.length === 1) {
                    writing.open();
                    await new Promise<void>((resolve) => {
                      if (context.signal.aborted) resolve();
                      else
                        context.signal.addEventListener(
                          "abort",
                          () => resolve(),
                          { once: true },
                        );
                    });
                  }
                },
              },
            },
          },
        },
      }),
    }),
  });
  runtime.add({
    manifest: consumer,
    load: async () => ({
      activate: async (host) => {
        const gateway = new FinalizationGateway(
          host.signal,
          host.lifetime.revokedSignal,
        );
        const handle = host.services!.journal!;
        journal = new SessionEventJournal({
          list: (sessionId) =>
            gateway.retryOnQuiesce(
              async () =>
                (await handle.call("list", {
                  sessionId,
                })) as readonly SessionEvent[],
            ),
          append: async () => {
            throw new Error("Expected batch journal");
          },
          appendBatch: (events) =>
            gateway.retryOnQuiesce(async () => {
              await handle.call("appendBatch", { events });
            }),
        });
        publisher = new RunEventPublisher(
          journal,
          { apply: (event) => event },
          () => {},
        );
        host.signal.addEventListener("abort", () => publisher.quiesce(), {
          once: true,
        });
        host.lifetime.finalize(async (lease) => {
          gateway.enter(lease);
          entered.open();
          await release.promise;
          try {
            await publisher.flush();
          } catch (error) {
            finalizationError = error;
            throw error;
          }
        });
      },
    }),
  });
  await runtime.reconcile(new Set([provider.id, consumer.id]));
  return {
    runtime,
    publisher,
    journal,
    entered,
    release,
    writing,
    stored,
    attempts,
    finalizationError: () => finalizationError,
  };
}

it.each([false, true])(
  "settles pending live journal data through real runtime finalization (write already started: %s)",
  async (inFlight) => {
    vi.useFakeTimers();
    const host = await fixture(inFlight);
    try {
      await host.publisher.publish({
        type: "model.text.delta",
        sessionId: "session" as SessionId,
        runId: "run" as RunId,
        delta: "pending",
      });
      if (inFlight) {
        await vi.advanceTimersByTimeAsync(25);
        await host.writing.promise;
      }
      const closing = host.runtime.close();
      await host.entered.promise;
      await vi.advanceTimersByTimeAsync(25);
      if (!inFlight) expect(host.attempts).toHaveLength(0);
      host.release.open();
      await closing;
      expect(host.finalizationError()).toBeUndefined();
      expect(host.runtime.list().every((entry) => !entry.error)).toBe(true);
      expect(host.stored).toHaveLength(1);
      expect(host.stored[0]).toMatchObject({
        seq: 1,
        payload: { type: "model.text.delta", delta: "pending" },
      });
      host.journal.assertValid(host.stored);
      expect(host.attempts.at(-1)?.completion).toBe(true);
      if (inFlight) {
        expect(host.attempts).toHaveLength(2);
        expect(host.attempts[1]?.events).toEqual(host.attempts[0]?.events);
      }
    } finally {
      host.release.open();
      await host.runtime.close();
      vi.useRealTimers();
    }
  },
);
