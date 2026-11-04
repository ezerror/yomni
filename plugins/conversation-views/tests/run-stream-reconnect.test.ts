import { expect, it, vi } from "vitest";
import type { RunEvent, SessionId } from "@anypal/contracts";
import { SessionEventJournal } from "@anypal/plugin-sdk/session-event-journal";
import { conversationOwner } from "../../../tools/test-fixtures/conversation-owner";
import { createRunComponent } from "../../runs/tests/fixtures/run-component";
import {
  connectRunStreams,
  RunStreamStore,
} from "../ui/features/chat/run-stream-store";

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open: () => open() };
}

it("settles an early cancelled real run after the view reconnects across its terminal event", async () => {
  const owner = await conversationOwner({ content: true });
  const sessionId = "00000000-0000-0000-0000-000000000001" as SessionId;
  const requested = gate();
  const cancelled = gate();
  const listeners = new Set<(event: RunEvent) => void>();
  const service = createRunComponent(
    owner.conversations as never,
    {
      resolve: async () => ({
        id: "fixture",
        enabled: true,
        protocol: "openai-chat",
        baseUrl: "https://fixture.invalid",
        models: ["fixture"],
      }),
    } as never,
    new SessionEventJournal(owner.runs.journal),
    (event) => {
      for (const listener of listeners) listener(event);
      if (event.type === "run.cancelled") cancelled.open();
    },
    () => ({
      async *stream(request) {
        requested.open();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          else
            request.signal.addEventListener("abort", () => resolve(), {
              once: true,
            });
        });
        request.signal.throwIfAborted();
      },
    }),
  );
  const api = {
    list: () => service.list(),
    onEvent: (listener: (event: RunEvent) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const store = new RunStreamStore();
  const refresh = vi.fn(async () => {
    await owner.conversations.get(sessionId);
  });
  let disconnect = connectRunStreams(store, api as never, refresh);
  try {
    const started = await service.start({
      projectId: "default",
      sessionId,
      content: "fixture cancellation",
      selection: {
        profileId: "fixture",
        model: "fixture",
        reasoningEffort: "none",
      },
    });
    await requested.promise;
    await vi.waitFor(() =>
      expect(store.getSession(sessionId).runId).toBe(started.runId),
    );
    // A normal view/effect reconnect can miss the live terminal event. Its
    // authoritative snapshot must still clear the stale running projection.
    disconnect();
    expect(service.cancel(started.runId)).toBe(true);
    await cancelled.promise;
    expect(
      (await service.list()).find((run) => run.sessionId === sessionId)?.status,
    ).toBe("cancelled");
    expect(store.getSession(sessionId).runId).toBe(started.runId);
    disconnect = connectRunStreams(store, api as never, refresh);
    await vi.waitFor(() =>
      expect(store.getSession(sessionId)).toMatchObject({
        runId: null,
        outcome: "cancelled",
      }),
    );
    expect(store.getRunning().has(sessionId)).toBe(false);
    expect(refresh).toHaveBeenCalled();
    expect(service.isSessionBusy(sessionId)).toBe(false);
  } finally {
    disconnect();
    await service.close();
  }
});
