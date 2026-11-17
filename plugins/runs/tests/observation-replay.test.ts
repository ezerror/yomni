import { it, expect } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  ObservationReplay,
  type ObservationTicket,
} from "../src/observation-replay";
import { writeJson } from "../src/atomic-json";

it("rebuilds a failed initial enqueue from the authoritative reconciliation source", async () => {
  const directory = await mkdtemp(join(tmpdir(), "observation-rebuild-"));
  let fail = true;
  let delivered = 0;
  const ticket = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    startMessageId: "u",
    endMessageId: "a",
    selection: { profileId: "profile", model: "test", reasoningEffort: "none" },
  } as Omit<ObservationTicket, "createdAt" | "nextAt" | "attempts">;
  const replay = new ObservationReplay(
    join(directory, "tickets.json"),
    async () => {
      delivered++;
      return "done";
    },
    async (path, value) => {
      if (fail) throw new Error("queue disk unavailable");
      await writeJson(path, value);
    },
    async () => {
      await replay.enqueue(ticket);
    },
  );
  try {
    await replay.initialize();
    await expect(replay.enqueue(ticket)).rejects.toThrow(
      "queue disk unavailable",
    );
    fail = false;
    await replay.pump(0);
    expect(delivered).toBe(1);
  } finally {
    await replay.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("rejects corrupt metadata without delivering or overwriting the original store", async () => {
  const directory = await mkdtemp(join(tmpdir(), "observation-corrupt-"));
  const path = join(directory, "tickets.json");
  const valid = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    startMessageId: "u",
    endMessageId: "a",
    selection: { profileId: "profile", model: "test", reasoningEffort: "none" },
    createdAt: 0,
    nextAt: 0,
    attempts: 0,
  };
  let calls = 0;
  try {
    for (const invalid of [
      [null],
      [{ ...valid, attempts: -1 }],
      [{ ...valid, endMessageId: "" }],
      [
        {
          ...valid,
          selection: { ...valid.selection, apiKey: "must not persist" },
        },
      ],
      [valid, valid],
    ]) {
      await writeJson(path, invalid);
      const before = await readFile(path, "utf8");
      const replay = new ObservationReplay(path, async () => {
        calls++;
        return "done";
      });
      await expect(replay.initialize()).rejects.toThrow(
        "Invalid observation replay store",
      );
      await replay.pump();
      await expect(replay.enqueue(valid as ObservationTicket)).rejects.toThrow(
        "unavailable",
      );
      await replay.close();
      expect(await readFile(path, "utf8")).toBe(before);
    }
    expect(calls).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("replays durable metadata after restart, delays failures and removes delivered work", async () => {
  const directory = await mkdtemp(join(tmpdir(), "observation-replay-"));
  const path = join(directory, "tickets.json");
  const ticket = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    startMessageId: "u",
    endMessageId: "a",
    selection: {
      profileId: "profile",
      model: "test",
      reasoningEffort: "none",
      harness: "yomni.pi-agent.runtime",
    },
  } as Omit<ObservationTicket, "createdAt" | "nextAt" | "attempts">;
  const first = new ObservationReplay(path, async () => "retry");
  await first.initialize();
  await first.enqueue(ticket);
  await first.enqueue(ticket);
  await first.close();
  let calls = 0;
  const resumed = new ObservationReplay(path, async (received) => {
    expect(received.startMessageId).toBe("u");
    expect(received.selection.harness).toBe("yomni.pi-agent.runtime");
    return ++calls === 1 ? "retry" : "done";
  });
  try {
    await resumed.initialize();
    await resumed.pump(0);
    await resumed.pump(1);
    expect(calls).toBe(1);
    await resumed.pump(60001);
    expect(calls).toBe(2);
    await resumed.pump(120000);
    expect(calls).toBe(2);
  } finally {
    await resumed.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps a task retryable when persisting its acknowledgement fails", async () => {
  const directory = await mkdtemp(join(tmpdir(), "observation-ack-"));
  const path = join(directory, "tickets.json");
  let rejectWrite = false;
  let delivered = 0;
  const replay = new ObservationReplay(
    path,
    async () => {
      delivered++;
      return "done";
    },
    async (path, value) => {
      if (rejectWrite) throw new Error("disk unavailable");
      await writeJson(path, value);
    },
  );
  try {
    await replay.initialize();
    await replay.enqueue({
      projectId: "p",
      sessionId: "s",
      runId: "r",
      startMessageId: "u",
      endMessageId: "a",
      selection: {
        profileId: "profile",
        model: "test",
        reasoningEffort: "none",
      },
    } as Omit<ObservationTicket, "createdAt" | "nextAt" | "attempts">);
    rejectWrite = true;
    await expect(replay.pump(0)).rejects.toThrow("disk unavailable");
    rejectWrite = false;
    await replay.pump(1);
    expect(delivered).toBe(2);
    await replay.pump(2);
    expect(delivered).toBe(2);
  } finally {
    await replay.close();
    await rm(directory, { recursive: true, force: true });
  }
});
