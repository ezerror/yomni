import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AssistantMemoryService,
  type AssistantMemoryPorts,
} from "../src/assistant-memory-service";
import { OctopMemoryWorker } from "../src/octop-memory-worker";

const instances: AssistantMemoryService[] = [];
const initialTime = Date.parse("2026-10-30T08:00:00.000Z");
const emptyExtraction = JSON.stringify({ candidates: [], episodes: [] });
type CapturedEvent = { session_id: string; content: string };

function extractionLatch() {
  let start!: () => void;
  let release!: () => void;
  let held = false;
  let modelSignal: AbortSignal | undefined;
  const started = new Promise<void>((done) => {
    start = done;
  });
  const released = new Promise<void>((done) => {
    release = done;
  });
  return {
    started,
    release,
    aborted: () => modelSignal?.aborted ?? false,
    hold: async (signal: AbortSignal) => {
      if (held) return;
      held = true;
      modelSignal = signal;
      start();
      await new Promise<void>((done, reject) => {
        const abort = () => reject(signal.reason);
        if (signal.aborted) {
          abort();
          return;
        }
        signal.addEventListener("abort", abort, { once: true });
        void released.then(() => {
          signal.removeEventListener("abort", abort);
          done();
        });
      });
    },
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(async () => {
  await Promise.all(instances.splice(0).map((instance) => instance.dispose()));
});

async function fixture(
  trigger: "idle" | "interval" = "idle",
  onExtraction?: (signal: AbortSignal) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), "yomni-memory-sessions-"));
  let seconds = 0;
  let run = 0;
  const batches: CapturedEvent[][] = [];
  const failingSessions = new Set<string>();
  const ports: AssistantMemoryPorts = {
    runtimeDirectory: resolve("runtime"),
    now: () => new Date(initialTime + seconds * 1000).toISOString(),
    model: async (_id, request, _settings, signal) => {
      const marker = "INPUT (raw events to extract from):";
      if (
        request.prompt.includes(marker) &&
        !request.prompt.includes("You are an Episode Extractor")
      ) {
        const events = JSON.parse(
          request.prompt.split(marker).at(-1)!.split("OUTPUT:")[0]!.trim(),
        ) as CapturedEvent[];
        batches.push(events);
        if (events.some((event) => failingSessions.has(event.session_id)))
          throw new Error("The test model is temporarily unavailable");
        await onExtraction?.(signal);
      }
      return emptyExtraction;
    },
  };
  const service = new AssistantMemoryService(directory, ports);
  instances.push(service);
  await service.request("one", "settings_save", {
    trigger,
    idleSeconds: 60,
    intervalSeconds: 60,
    maxRetries: 0,
  });
  return {
    directory,
    service,
    ports,
    batches,
    failingSessions,
    advance: (value: number) => {
      seconds = value;
    },
    capture: async (sessionId: string) => {
      const runId = `turn-${++run}`;
      const timestamp = ports.now!();
      await service.capture("one", {
        runId,
        sessionId,
        user: `Evidence from ${sessionId}, ${runId}`,
        assistant: `Response for ${sessionId}, ${runId}`,
        userAt: timestamp,
        assistantAt: timestamp,
      });
    },
    sessions: () =>
      [
        ...new Set(
          batches.flatMap((batch) => batch.map((event) => event.session_id)),
        ),
      ].sort(),
  };
}

async function idle(service: AssistantMemoryService) {
  await expect
    .poll(() => service.request("one", "status"), { timeout: 8000 })
    .toMatchObject({ extracting: false });
}

async function seedRecentEvents(directory: string) {
  const hash = createHash("sha256").update("one").digest("hex");
  const location = join(directory, "octop", hash);
  const runtime = resolve("runtime");
  // One bundled-Python call populates real SQLite/FTS without 502 host IPC calls.
  await promisify(execFile)(
    join(
      runtime,
      "python/python",
      process.platform === "win32" ? "python.exe" : "bin/python3",
    ),
    [
      "-B",
      "-c",
      [
        "import sys",
        "from datetime import UTC, datetime, timedelta",
        "sys.path.insert(0, sys.argv[1])",
        "from worker import Worker",
        "from octop_memory.types import RawEvent",
        "worker = Worker(sys.argv[2], sys.argv[3], sys.argv[4])",
        "start = datetime(2026, 10, 30, 8, 0, 11, tzinfo=UTC)",
        "worker.memory.add_raw_batch([RawEvent(id=f'recent-{i}', host='yomni', session_id='session-b', thread_id='session-b', user=None, timestamp=start + timedelta(milliseconds=i), event_type='user_message', content=f'Recent evidence {i}') for i in range(502)])",
      ].join("\n"),
      runtime,
      join(location, "memory.sqlite"),
      `yomni_${hash.slice(0, 24)}`,
      join(location, "workspace"),
    ],
    { timeout: 10000, windowsHide: true },
  );
}

describe("per-session memory extraction scheduling", { timeout: 20000 }, () => {
  it("keeps both new sessions when captures finish their settings reads in an interleaved order", async () => {
    const f = await fixture();
    const context = new AsyncLocalStorage<{
      sessionId: string;
      committed: boolean;
    }>();
    const gates = new Map(
      ["session-a", "session-b"].map(
        (sessionId) =>
          [sessionId, { entered: deferred(), release: deferred() }] as const,
      ),
    );
    const request = OctopMemoryWorker.prototype.request;
    const requestSpy = vi
      .spyOn(OctopMemoryWorker.prototype, "request")
      .mockImplementation(function <T>(
        this: OctopMemoryWorker,
        ...args: Parameters<OctopMemoryWorker["request"]>
      ): Promise<T> {
        return request.call(this, ...args).then((result) => {
          const capture = context.getStore();
          if (
            capture &&
            args[0] === "capture_turn" &&
            args[1]?.sessionId === capture.sessionId
          )
            capture.committed = true;
          return result as T;
        });
      });
    const settings = f.service.settings.bind(f.service);
    const settingsSpy = vi
      .spyOn(f.service, "settings")
      .mockImplementation(async (id) => {
        const value = await settings(id);
        const capture = context.getStore();
        if (capture?.committed) {
          const gate = gates.get(capture.sessionId)!;
          gate.entered.resolve();
          await gate.release.promise;
        }
        return value;
      });
    const captures: Promise<void>[] = [];
    try {
      for (const sessionId of gates.keys())
        captures.push(
          context.run({ sessionId, committed: false }, () =>
            f.capture(sessionId),
          ),
        );
      await Promise.all(
        [...gates.values()].map((gate) => gate.entered.promise),
      );
      gates.get("session-a")!.release.resolve();
      await captures[0];
      gates.get("session-b")!.release.resolve();
      await captures[1];
    } finally {
      for (const gate of gates.values()) gate.release.resolve();
      await Promise.allSettled(captures);
      settingsSpy.mockRestore();
      requestSpy.mockRestore();
      context.disable();
    }
    expect(await f.service.request("one", "stats_counts")).toMatchObject({
      raw_events: 4,
    });
    f.advance(60);
    await f.service.tick();
    await expect
      .poll(f.sessions, { timeout: 8000 })
      .toEqual(["session-a", "session-b"]);
    await idle(f.service);
    expect(await f.service.request("one", "status")).toEqual({
      extracting: false,
      pending: false,
      failed: false,
    });
  });

  it.each(["idle", "interval"] as const)(
    "keeps %s deadlines independent when another session stays active",
    async (trigger) => {
      const f = await fixture(trigger);
      await f.capture("session-a");
      f.advance(30);
      await f.capture("session-b");
      f.advance(50);
      await f.capture("session-b");

      f.advance(60);
      await f.service.tick();
      await expect.poll(f.sessions, { timeout: 8000 }).toEqual(["session-a"]);
      await idle(f.service);
      expect(await f.service.request("one", "status")).toMatchObject({
        pending: true,
        failed: false,
      });

      f.advance(trigger === "interval" ? 89 : 109);
      await f.service.tick();
      await idle(f.service);
      expect(f.sessions()).toEqual(["session-a"]);
      f.advance(trigger === "interval" ? 90 : 110);
      await f.service.tick();
      await expect
        .poll(f.sessions, { timeout: 8000 })
        .toEqual(["session-a", "session-b"]);
      await idle(f.service);
      expect(await f.service.request("one", "status")).toEqual({
        extracting: false,
        pending: false,
        failed: false,
      });
    },
  );

  it("keeps another session pending after a targeted manual extraction", async () => {
    const f = await fixture();
    await f.capture("session-a");
    await f.capture("session-b");
    expect(await f.service.extract("one", "session-a")).toMatchObject({
      failed: false,
      results: [{ session_id: "session-a", events_extracted: 2 }],
    });
    expect(await f.service.request("one", "status")).toMatchObject({
      pending: true,
    });
    f.advance(60);
    await f.service.tick();
    await expect
      .poll(f.sessions, { timeout: 8000 })
      .toEqual(["session-a", "session-b"]);
    await idle(f.service);
    expect(f.batches.map((batch) => batch[0]!.session_id)).toEqual([
      "session-a",
      "session-b",
    ]);
    expect(await f.service.request("one", "status")).toMatchObject({
      pending: false,
    });
  });

  it("retains a newer turn captured while the same session is being extracted", async () => {
    const latch = extractionLatch();
    const f = await fixture("idle", latch.hold);
    await f.capture("session-a");
    f.advance(60);
    const first = f.service.extract("one", "session-a");
    await latch.started;
    f.advance(70);
    await f.capture("session-a");
    latch.release();
    expect(await first).toMatchObject({
      failed: false,
      results: [{ session_id: "session-a", events_extracted: 2 }],
    });
    expect(await f.service.request("one", "status")).toMatchObject({
      pending: true,
    });
    f.advance(129);
    await f.service.tick();
    await idle(f.service);
    expect(f.batches).toHaveLength(1);
    f.advance(130);
    await f.service.tick();
    await expect.poll(() => f.batches.length, { timeout: 8000 }).toBe(2);
    await idle(f.service);
    expect(
      f.batches.map((batch) => batch.map((event) => event.content).sort()),
    ).toEqual([
      ["Evidence from session-a, turn-1", "Response for session-a, turn-1"],
      ["Evidence from session-a, turn-2", "Response for session-a, turn-2"],
    ]);
    expect(await f.service.request("one", "status")).toEqual({
      extracting: false,
      pending: false,
      failed: false,
    });
  });

  it("cancels a different session's queued extraction without stopping the active session", async () => {
    const latch = extractionLatch();
    const f = await fixture("idle", latch.hold);
    await f.capture("session-a");
    f.advance(30);
    await f.capture("session-b");
    f.advance(60);
    const first = f.service.extract("one", "session-a");
    await latch.started;
    const controller = new AbortController();
    const second = f.service.extract("one", "session-b", controller.signal);
    const cancelled = expect(second).rejects.toMatchObject({
      name: "AbortError",
    });
    controller.abort();
    await cancelled;
    expect(latch.aborted()).toBe(false);
    expect(await f.service.request("one", "status")).toEqual({
      extracting: true,
      pending: true,
      failed: false,
    });
    expect(f.sessions()).toEqual(["session-a"]);
    latch.release();
    expect(await first).toMatchObject({
      failed: false,
      results: [{ session_id: "session-a", events_extracted: 2 }],
    });
    expect(await f.service.request("one", "status")).toMatchObject({
      pending: true,
    });
    f.advance(90);
    await f.service.tick();
    await expect
      .poll(f.sessions, { timeout: 8000 })
      .toEqual(["session-a", "session-b"]);
    await idle(f.service);
    expect(await f.service.request("one", "status")).toEqual({
      extracting: false,
      pending: false,
      failed: false,
    });
  });

  it("continues another session's schedule after one session fails", async () => {
    const f = await fixture();
    f.failingSessions.add("session-a");
    await f.capture("session-a");
    f.advance(30);
    await f.capture("session-b");
    f.advance(60);
    await f.service.tick();
    await expect
      .poll(() => f.service.request("one", "status"), { timeout: 8000 })
      .toMatchObject({ extracting: false, pending: true, failed: true });
    f.advance(90);
    await f.service.tick();
    await expect
      .poll(f.sessions, { timeout: 8000 })
      .toEqual(["session-a", "session-b"]);
    await idle(f.service);
    expect(await f.service.request("one", "status")).toMatchObject({
      pending: true,
      failed: true,
    });
    f.failingSessions.clear();
    expect(await f.service.extract("one", "session-a")).toMatchObject({
      failed: false,
    });
    expect(await f.service.request("one", "status")).toEqual({
      extracting: false,
      pending: false,
      failed: false,
    });
  });

  it("restores multiple sessions and their deadlines after restart", async () => {
    const f = await fixture();
    await f.capture("session-a");
    f.advance(30);
    await f.capture("session-b");
    await f.service.dispose();
    const reopened = new AssistantMemoryService(f.directory, f.ports);
    instances.push(reopened);
    await reopened.register("one");
    f.advance(60);
    await reopened.tick();
    await expect.poll(f.sessions, { timeout: 8000 }).toEqual(["session-a"]);
    await idle(reopened);
    expect(await reopened.request("one", "status")).toMatchObject({
      pending: true,
    });
    f.advance(90);
    await reopened.tick();
    await expect
      .poll(f.sessions, { timeout: 8000 })
      .toEqual(["session-a", "session-b"]);
    await idle(reopened);
    expect(await reopened.request("one", "status")).toMatchObject({
      pending: false,
    });
  });

  it("restores the legacy single-session pending file", async () => {
    const f = await fixture();
    await f.capture("session-a");
    await f.service.dispose();
    const hash = createHash("sha256").update("one").digest("hex");
    await writeFile(
      join(f.directory, "octop", hash, "pending.json"),
      JSON.stringify({
        sessionId: "session-a",
        at: initialTime + 60000,
        lastTurnAt: initialTime,
      }),
    );
    const reopened = new AssistantMemoryService(f.directory, f.ports);
    instances.push(reopened);
    await reopened.register("one");
    expect(await reopened.request("one", "status")).toMatchObject({
      pending: true,
    });
    f.advance(60);
    await reopened.tick();
    await expect.poll(f.sessions, { timeout: 8000 }).toEqual(["session-a"]);
    await idle(reopened);
    expect(await reopened.request("one", "status")).toMatchObject({
      pending: false,
    });
  });

  it("forgets only the selected session's pending work", async () => {
    const f = await fixture();
    await f.capture("session-b");
    await f.capture("session-a");
    await f.service.forgetSession("one", "session-a");
    expect(await f.service.request("one", "status")).toMatchObject({
      pending: true,
    });
    expect(await f.service.request("one", "stats_counts")).toMatchObject({
      raw_events: 2,
    });
    f.advance(60);
    await f.service.tick();
    await expect.poll(f.sessions, { timeout: 8000 }).toEqual(["session-b"]);
    await idle(f.service);
    expect(await f.service.request("one", "status")).toMatchObject({
      pending: false,
    });
  });

  it.each(["automatic", "manual"] as const)(
    "extracts an older session outside the newest 500 events through %s extraction",
    async (mode) => {
      const f = await fixture();
      if (mode === "manual")
        await f.service.request("one", "settings_save", { automatic: false });
      await f.capture("session-a");
      f.advance(10);
      await f.capture("session-b");
      await seedRecentEvents(f.directory);
      expect(await f.service.request("one", "stats_counts")).toMatchObject({
        raw_events: 506,
      });
      if (mode === "automatic") {
        f.advance(70);
        await f.service.tick();
      } else {
        expect(await f.service.request("one", "extract")).toMatchObject({
          failed: false,
        });
      }
      await expect
        .poll(f.sessions, { timeout: 8000 })
        .toEqual(["session-a", "session-b"]);
      await idle(f.service);
      expect(
        f.batches.find((batch) => batch[0]?.session_id === "session-a"),
      ).toHaveLength(2);
      expect(
        f.batches.find((batch) => batch[0]?.session_id === "session-b"),
      ).toHaveLength(504);
      expect(await f.service.request("one", "status")).toEqual({
        extracting: false,
        pending: false,
        failed: false,
      });
    },
  );
});
