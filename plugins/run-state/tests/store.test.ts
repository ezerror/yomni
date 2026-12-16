import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  appendFile,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ChatMessage,
  RunId,
  SessionId,
  SessionEvent,
} from "@yomni/contracts";
import type { RunSessionData } from "@yomni/contracts/run-state";
import { SessionEventJournal } from "../../../packages/agent-host/src/session-event-journal";
import { RunStateStore } from "../src/store";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open), rename: vi.fn(fs.rename) };
});

const roots: string[] = [];
const stores: RunStateStore[] = [];
async function directory() {
  const root = await mkdtemp(join(tmpdir(), "yomni-run-state-"));
  roots.push(root);
  return root;
}
async function openStore(root = "") {
  const store = new RunStateStore(root || (await directory()));
  stores.push(store);
  await store.initialize();
  return store;
}
const sessionId = () => randomUUID() as SessionId;
const runId = () => randomUUID() as RunId;
const message = (id: string): ChatMessage => ({
  id,
  role: "user",
  content: id,
  createdAt: new Date().toISOString(),
});
const data = (
  id = runId(),
  status: NonNullable<RunSessionData["run"]>["status"] = "running",
): RunSessionData => ({
  run: {
    version: 1,
    runId: id,
    status,
    phase: "model",
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  pendingInputs: [],
  pendingObservations: [],
});
const journal = (store: RunStateStore) =>
  new SessionEventJournal({
    list: (id) => store.events(id),
    append: (event) => store.append(event),
    appendBatch: (events) => store.appendBatch(events),
  });

it("validates a whole journal batch before writing, preserves all original events on disk and accepts an already-written prefix", async () => {
  const root = await directory();
  const store = await openStore(root);
  const id = sessionId();
  const run = runId();
  const staged: SessionEvent[] = [];
  const source = new SessionEventJournal({
    list: async () => [],
    append: async (event) => {
      staged.push(event);
    },
  });
  await source.appendBatch(
    ["{", '"path":"test"', "}"].map((payload) => ({
      sessionId: id,
      runId: run,
      source: "model" as const,
      type: "tool.input.delta",
      payload,
    })),
  );
  await expect(
    store.appendBatch([staged[0]!, { ...staged[1]!, hash: "invalid" }]),
  ).rejects.toThrow();
  expect(await store.events(id)).toEqual([]);
  await store.append(staged[0]!);
  await expect(
    store.appendBatch([{ ...staged[0]!, payload: "tampered" }, staged[1]!]),
  ).rejects.toThrow();
  expect(await store.events(id)).toEqual([staged[0]]);
  await store.appendBatch(staged);
  await store.close();
  const restored = await openStore(root);
  expect(await restored.events(id)).toEqual(staged);
  expect(
    (await readFile(join(root, `${id}.events.jsonl`), "utf8"))
      .trimEnd()
      .split("\n"),
  ).toHaveLength(3);
  source.assertValid(await restored.events(id));
});

afterEach(async () => {
  await Promise.allSettled(stores.splice(0).map((store) => store.close()));
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

it("owns execution facts without a conversation or project provider and serializes competing CAS writes", async () => {
  const root = await directory();
  const store = await openStore(root);
  const id = sessionId();
  const initial = data();
  const changes: number[] = [];
  store.subscribe((change) => changes.push(change.revision));
  const results = await Promise.allSettled([
    store.commit({ sessionId: id, expectedRevision: 0, data: initial }),
    store.commit({ sessionId: id, expectedRevision: 0, data: data() }),
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  expect(changes).toEqual([1]);
  expect(await store.get(id)).toMatchObject({ revision: 1, data: initial });
  await store.close();
  const reopened = await openStore(root);
  expect((await reopened.get(id))?.data.run?.runId).toBe(initial.run?.runId);
  expect((await reopened.list())[0]).not.toHaveProperty("projectId");
});

it("keeps an unchanged revision readable after a blocked replacement, including the first write", async () => {
  const store = await openStore();
  const id = sessionId();
  const initial = data();
  const changes: number[] = [];
  const busy = Object.assign(new Error("Windows file lock"), {
    code: "EPERM",
    syscall: "rename",
  });
  store.subscribe((change) => changes.push(change.revision));
  const start = { sessionId: id, expectedRevision: 0, data: initial };
  vi.mocked(rename).mockRejectedValueOnce(busy);
  await expect(store.commit(start)).rejects.toBe(busy);
  expect(await store.get(id)).toBeNull();
  const first = await store.commit(start);
  vi.mocked(rename).mockRejectedValueOnce(busy);
  await expect(
    store.updateDraft(id, initial.run!.runId, { content: "partial" }),
  ).rejects.toBe(busy);
  expect(await store.get(id)).toEqual(first);
  expect(await store.list()).toEqual([first]);
  const next = await store.updateDraft(id, initial.run!.runId, {
    content: "final",
  });
  expect(next.data.run?.content).toBe("final");
  expect(changes).toEqual([1, 2]);
  await store.close();
});

it("blocks retries when another writer changed the content at the same revision", async () => {
  const root = await directory();
  const store = await openStore(root);
  const id = sessionId();
  const initial = data();
  const before = await store.commit({
    sessionId: id,
    expectedRevision: 0,
    data: initial,
  });
  const fs =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  const path = join(root, id + ".state.json");
  const external = {
    ...before,
    data: { ...before.data, run: { ...before.data.run, content: "external" } },
  };
  await fs.writeFile(path, JSON.stringify(external));
  const busy = Object.assign(new Error("Locked"), {
    code: "EPERM",
    syscall: "rename",
  });
  vi.mocked(rename).mockRejectedValueOnce(busy);
  await expect(
    store.updateDraft(id, initial.run!.runId, { content: "late" }),
  ).rejects.toBe(busy);
  await expect(store.get(id)).rejects.toMatchObject({ code: "UNAVAILABLE" });
  await expect(store.close()).rejects.toBeInstanceOf(AggregateError);
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(external);
});

it("does not overwrite a replacement that reached disk before its acknowledgement was lost", async () => {
  const root = await directory();
  const store = await openStore(root);
  const id = sessionId();
  const initial = data();
  await store.commit({ sessionId: id, expectedRevision: 0, data: initial });
  const fs =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  const failed = Object.assign(new Error("Lost acknowledgement"), {
    code: "EBUSY",
    syscall: "rename",
  });
  vi.mocked(rename).mockImplementationOnce(async (...args) => {
    await fs.rename(...args);
    throw failed;
  });
  await expect(
    store.updateDraft(id, initial.run!.runId, { content: "on disk" }),
  ).rejects.toBe(failed);
  await expect(
    store.updateDraft(id, initial.run!.runId, { content: "late" }),
  ).rejects.toMatchObject({ code: "UNAVAILABLE" });
  await expect(store.close()).rejects.toBeInstanceOf(AggregateError);
  const restored = await openStore(root);
  expect(await restored.get(id)).toMatchObject({
    revision: 2,
    data: { run: { content: "on disk" } },
  });
});

it("rejects old-run and terminal drafts and leaves native checkpoint fields intact", async () => {
  const store = await openStore();
  const id = sessionId();
  const first = data();
  await store.commit({ sessionId: id, expectedRevision: 0, data: first });
  const next = await store.updateDraft(id, first.run!.runId, {
    content: "partial",
    thinking: undefined,
  });
  expect(next.data.run).toMatchObject({
    content: "partial",
    runId: first.run!.runId,
  });
  await expect(
    store.updateDraft(id, runId(), { content: "late" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await store.commit({
    sessionId: id,
    expectedRevision: next.revision,
    data: data(first.run!.runId, "completed"),
  });
  await expect(
    store.updateDraft(id, first.run!.runId, { content: "late" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await store.get(id))?.data.run).not.toHaveProperty("content");
});

it("binds queue claims to a caller and token, releases only matching claims and forgets claims on restart", async () => {
  const root = await directory();
  const store = await openStore(root);
  const id = sessionId();
  await store.commit({
    sessionId: id,
    expectedRevision: 0,
    data: { ...data(), pendingInputs: [message("one"), message("two")] },
  });
  const claim = await store.claim(id, ["one"], "caller-a");
  await store.release(id, claim.claimId, "caller-b");
  await expect(store.claim(id, ["one"], "caller-b")).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(
    store.claim(id, ["two", "absent"], "caller-b"),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const second = await store.claim(id, ["two"], "caller-b");
  expect(second.messages.map((input) => input.id)).toEqual(["two"]);
  await store.release(id, claim.claimId, "caller-a");
  await expect(store.claim(id, ["one"], "caller-b")).resolves.toMatchObject({
    messages: [{ id: "one" }],
  });
  await store.close();
  const reopened = await openStore(root);
  const current = await reopened.claim(id, ["one"], "caller-a");
  await reopened.release(id, claim.claimId, "caller-a");
  await expect(reopened.claim(id, ["one"], "caller-b")).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await reopened.release(id, current.claimId, "caller-a");
});

it("persists a pending intent before changing run truth and requires its caller's matching receipt", async () => {
  const root = await directory();
  const store = await openStore(root);
  const id = sessionId();
  const initial = data();
  await store.commit({ sessionId: id, expectedRevision: 0, data: initial });
  const operationId = randomUUID();
  const input = {
    sessionId: id,
    expectedRevision: 1,
    operationId,
    recordBase: {
      messageCount: 0,
      hash: "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
    },
    recordCommit: {
      id,
      expectedRevision: 1,
      operationId,
      appendMessages: [message("result")],
    },
    next: data(initial.run!.runId, "completed"),
  };
  const intent = await store.prepare(input, "coordinator");
  expect(await store.prepare(input, "coordinator")).toEqual(intent);
  expect((await store.get(id))?.data.run?.status).toBe("running");
  await expect(
    store.commit({ sessionId: id, expectedRevision: 2, data: initial }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    store.updateDraft(id, initial.run!.runId, { content: "late" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await store.pending("another-caller")).toEqual([]);
  await store.close();
  const reopened = await openStore(root);
  expect(await reopened.pending("coordinator")).toEqual([intent]);
  const acknowledgement = {
    sessionId: id,
    receipt: { operationId, revision: 2, cursor: 2 },
  };
  await expect(
    reopened.acknowledge(acknowledgement, "another-caller"),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const terminal = await reopened.acknowledge(acknowledgement, "coordinator");
  expect(terminal).toMatchObject({
    revision: 3,
    recordRevision: 2,
    data: { run: { status: "completed" } },
  });
  expect(terminal).not.toHaveProperty("pendingCommit");
  expect(await reopened.acknowledge(acknowledgement, "coordinator")).toEqual(
    terminal,
  );
});

it("retains native journal hashing and sequence with concurrent producers and idempotent tail retry", async () => {
  const root = await directory();
  const store = await openStore(root);
  const events = journal(store);
  const id = sessionId();
  const run = runId();
  const committed = await Promise.all(
    [1, 2, 3].map((index) =>
      events.append({
        sessionId: id,
        runId: run,
        source: "kernel",
        type: "step",
        payload: { index, omitted: undefined },
      }),
    ),
  );
  await store.append(committed[2]!);
  expect((await events.read(id)).map((event) => event.seq)).toEqual([1, 2, 3]);
  await expect(
    store.append({ ...committed[2]!, seq: 4 }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await store.close();
  const reopened = await openStore(root);
  expect(await journal(reopened).read(id)).toEqual(
    JSON.parse(JSON.stringify(committed)),
  );
});

it.each(["refused", "partial-frame", "sync-receipt"] as const)(
  "retries a journal batch in place after %s without blocking execution state",
  async (fault) => {
    const root = await directory();
    const store = await openStore(root);
    const events = journal(store);
    const id = sessionId();
    const run = data();
    await store.commit({ sessionId: id, expectedRevision: 0, data: run });
    const draft = {
      sessionId: id,
      runId: run.run!.runId,
      source: "model" as const,
      type: "model.text.delta",
    };
    const first = await events.append({ ...draft, payload: "first" });
    const write = events.createBatchWriter([
      { ...draft, payload: "sealed" },
      { ...draft, payload: "tail 记录🐈" },
    ]);
    const diskFull = Object.assign(new Error("disk unavailable"), {
      code: "ENOSPC",
    });
    const fs =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    let originalFrames: readonly SessionEvent[] = [];
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const file = await fs.open(...args);
      if (fault === "sync-receipt")
        vi.spyOn(file, "sync").mockRejectedValueOnce(diskFull);
      const writeFile = file.writeFile.bind(file);
      vi.spyOn(file, "writeFile").mockImplementationOnce(
        async (body, options) => {
          originalFrames = String(body)
            .trimEnd()
            .split("\n")
            .map((line) => JSON.parse(line) as SessionEvent);
          if (fault === "sync-receipt") return writeFile(body, options);
          if (fault === "partial-frame") {
            const bytes = Buffer.from(String(body));
            const end = bytes.indexOf(Buffer.from("🐈")) + 2;
            await writeFile(bytes.subarray(0, end), options);
          }
          throw diskFull;
        },
      );
      return file;
    });

    await expect(write()).rejects.toMatchObject({ code: "ENOSPC" });
    await expect(store.get(id)).resolves.toMatchObject({ data: run });
    await expect(store.list()).resolves.toHaveLength(1);
    await expect(store.flush()).rejects.toThrow(
      "Run event storage requires recovery",
    );
    const recovered = vi.fn();
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const file = await fs.open(...args);
      const sync = file.sync.bind(file);
      vi.spyOn(file, "sync").mockImplementationOnce(async () => {
        recovered(args[1]);
        await sync();
      });
      return file;
    });
    await write();
    expect(recovered).toHaveBeenCalledExactlyOnceWith("r+");
    const later = await events.append({ ...draft, payload: "later" });
    await store.close();

    const reopened = await openStore(root);
    const history = await journal(reopened).read(id);
    expect(history.map((item) => item.payload)).toEqual([
      first.payload,
      "sealed",
      "tail 记录🐈",
      later.payload,
    ]);
    expect(history.map((item) => item.seq)).toEqual([1, 2, 3, 4]);
    expect(history.slice(1, 3)).toEqual(originalFrames);
  },
);

it("truncates only an unsealed journal tail at a UTF-8 frame boundary and rejects sealed corruption", async () => {
  const root = await directory();
  const store = await openStore(root);
  const id = sessionId();
  const first = await journal(store).append({
    sessionId: id,
    runId: runId(),
    source: "tool",
    type: "output",
    payload: { content: "记录🐈" },
  });
  await store.close();
  const path = join(root, `${id}.events.jsonl`);
  await appendFile(path, '{"partial":"记录🐈');
  const reopened = await openStore(root);
  expect(await reopened.events(id)).toEqual([first]);
  expect(await readFile(path, "utf8")).toBe(`${JSON.stringify(first)}\n`);
  await reopened.close();
  await appendFile(path, "{}\n");
  const corrupted = await openStore(root);
  await expect(corrupted.events(id)).rejects.toThrow();
});

it("tombstones both execution state and journal before deletion, so late saves cannot resurrect them", async () => {
  const root = await directory();
  const store = await openStore(root);
  const id = sessionId();
  const state = data();
  await store.commit({ sessionId: id, expectedRevision: 0, data: state });
  const event = await journal(store).append({
    sessionId: id,
    runId: state.run!.runId,
    source: "host",
    type: "created",
    payload: null,
  });
  await store.erase(id);
  await store.erase(id);
  await expect(
    store.commit({ sessionId: id, expectedRevision: 0, data: state }),
  ).rejects.toMatchObject({ code: "DELETED" });
  await expect(store.append(event)).rejects.toMatchObject({ code: "DELETED" });
  await store.close();
  const reopened = await openStore(root);
  expect(await reopened.get(id)).toBeNull();
  expect(await reopened.events(id)).toEqual([]);
  await expect(
    reopened.commit({ sessionId: id, expectedRevision: 0, data: state }),
  ).rejects.toMatchObject({ code: "DELETED" });
});

it("waits for accepted storage writes when closing and rejects subsequent admissions", async () => {
  const store = await openStore();
  const id = sessionId();
  const accepted = store.commit({
    sessionId: id,
    expectedRevision: 0,
    data: data(),
  });
  const closing = store.close();
  await expect(accepted).resolves.toMatchObject({ revision: 1 });
  await closing;
  expect(store.close()).toBe(closing);
  expect(() => store.get(id)).toThrow();
});

it("atomically closes an empty input queue and keeps it closed until the next run generation", async () => {
  const store = await openStore();
  const id = sessionId();
  const initial = data();
  await store.commit({ sessionId: id, expectedRevision: 0, data: initial });
  const closing = store.readQueue(id, "worker", {});
  const late = store.enqueue(id, message("late"));
  await expect(closing).resolves.toMatchObject({ closed: true, messages: [] });
  await expect(late).rejects.toMatchObject({ code: "CONFLICT" });
  await store.commit({ sessionId: id, expectedRevision: 2, data: initial });
  await expect(store.enqueue(id, message("still-late"))).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await store.commit({ sessionId: id, expectedRevision: 3, data: data() });
  await expect(store.enqueue(id, message("new-run"))).resolves.toBeUndefined();
});

it("enforces claims during queue edits and releases selected messages without losing the rest of a batch", async () => {
  const store = await openStore();
  const id = sessionId();
  const initial = {
    ...data(),
    pendingInputs: [message("one"), message("two")],
  };
  await store.commit({ sessionId: id, expectedRevision: 0, data: initial });
  const claimed = await store.readQueue(id, "worker", {});
  await expect(
    store.changeQueue(id, "one", { remove: true }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await store.release(id, claimed.claimId!, "worker", undefined, "one");
  await store.changeQueue(id, "one", { content: "Edited input" });
  await expect(
    store.changeQueue(id, "one", { move: "down" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await store.queueView(id)).claimedIds).toEqual(["two"]);
  const current = await store.get(id);
  await store.commit({
    sessionId: id,
    expectedRevision: current!.revision,
    data: {
      ...current!.data,
      run: { ...current!.data.run!, status: "cancelled" },
    },
  });
  expect((await store.queueView(id)).claimedIds).toEqual([]);
  await expect(
    store.clearQueue(id, ["one", "two"], ["Edited input", "two", "extra"]),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await store.clearQueue(id, ["one", "two"], ["Edited input", "two"]);
  expect((await store.queueView(id)).inputs).toEqual([]);
});
