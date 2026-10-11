import { it, expect, vi } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Conversation, SessionId } from "@modera/contracts";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { RunService } from "./fixtures/default-agent";

const unusedModels = { connections: undefined } as never;

it("drains a second deletion arriving during an active cleanup pass without waiting for the timer", async () => {
  const records = new Map(
    ["a", "b"].map((id) => [
      id,
      {
        id: id as SessionId,
        projectId: "p",
        title: id,
        createdAt: "now",
        updatedAt: "now",
        messages: [],
      } as Conversation,
    ]),
  );
  const conversations = new ConversationService({
    list: async () => [...records.values()],
    get: async (id) => records.get(id) ?? null,
    save: async (value) => {
      records.set(value.id, value);
    },
  });
  let release!: () => void, entered!: () => void;
  const pending = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      entered = resolve;
    });
  const runs = new RunService(
    conversations,
    unusedModels,
    null!,
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      owners: () => ["memory"],
      deliver: async (_owner, event) => {
        if (event.sessionId === "a") {
          entered();
          await pending;
        }
        return true;
      },
    },
  );
  try {
    await runs.deleteSession("a" as SessionId);
    await started;
    await runs.deleteSession("b" as SessionId);
    release();
    await vi.waitFor(() =>
      expect(records.get("b")!.pendingPluginCleanup?.owners).toEqual([]),
    );
  } finally {
    release();
    await runs.closeObservationReplay();
  }
});

it.each([false, true])(
  "revokes execution after a committed deletion with cleanup failure (committed=%s)",
  async (committed) => {
    let stored: Conversation = {
      id: "s" as SessionId,
      projectId: "p",
      title: "source",
      createdAt: "now",
      updatedAt: "now",
      messages: [],
    };
    const conversations = new ConversationService({
      list: async () => [stored],
      get: async () => stored,
      save: async (value) => {
        if (committed) stored = value;
        throw new Error("file locked");
      },
    });
    const setPending = vi.fn();
    const runs = new RunService(
      conversations,
      unusedModels,
      null!,
      () => {},
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { owners: () => ["memory"], deliver: async () => false, setPending },
    );
    const cancel = vi.spyOn(runs, "cancelSession");
    try {
      await expect(runs.deleteSession(stored.id, true)).rejects.toThrow(
        "file locked",
      );
      if (committed) {
        expect(cancel).toHaveBeenCalledWith(stored.id);
        expect(setPending).toHaveBeenCalledWith(["memory"]);
        expect(stored.pendingPluginCleanup).toEqual({
          owners: ["memory"],
          forgetDerivedData: true,
        });
      } else {
        expect(cancel).not.toHaveBeenCalled();
        expect(setPending).not.toHaveBeenCalled();
        expect(stored.deletedAt).toBeUndefined();
      }
    } finally {
      await runs.closeObservationReplay();
    }
  },
);

it("retries session cleanup independently of a corrupt observation queue and stops its timer on close", async () => {
  const root = await mkdtemp(join(tmpdir(), "cleanup-replay-"));
  const queue = join(root, "observations.json");
  await writeFile(queue, "not valid JSON");
  let stored: Conversation = {
    id: "s" as SessionId,
    projectId: "p",
    title: "deleted",
    createdAt: "now",
    updatedAt: "now",
    deletedAt: "now",
    messages: [],
    pendingPluginCleanup: { owners: ["memory"], forgetDerivedData: true },
  };
  const conversations = new ConversationService({
    list: async () => [stored],
    get: async () => stored,
    save: async (value) => {
      stored = value;
    },
  });
  const deliver = vi
    .fn(async () => true)
    .mockRejectedValueOnce(new Error("temporary storage failure"));
  const setPending = vi.fn();
  const runs = new RunService(
    conversations,
    unusedModels,
    null!,
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async () => "done",
    { owners: () => ["memory"], deliver, setPending },
  );
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await expect(runs.initializeObservationReplay(queue)).rejects.toThrow();
    vi.useFakeTimers();
    await runs.startSessionCleanupReplay();
    expect(stored.pendingPluginCleanup?.owners).toEqual(["memory"]);
    expect(setPending).toHaveBeenLastCalledWith(["memory"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(stored.pendingPluginCleanup?.owners).toEqual([]);
    expect(setPending).toHaveBeenLastCalledWith([]);
    await runs.closeObservationReplay();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await runs.closeObservationReplay();
    vi.useRealTimers();
    warning.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
