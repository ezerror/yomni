import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThreadBinding } from "../src/adapter";
import { ConnectionStore } from "../src/connection-store";

const rename = vi.hoisted(() => vi.fn());
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: rename.mockImplementation(fs.rename) };
});

let root: string;
let store: ConnectionStore;
const old = { threadId: "original", lastMessageId: "old" };
const next = { ...old, lastMessageId: "new", runId: "run", pending: true };
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "checkpoint-integrity-"));
  store = new ConnectionStore(root);
});
afterEach(async () => rm(root, { recursive: true, force: true, maxRetries: 4 }));

const invalid = [
  "null", "false", "[]", "{}", '{"private-marker":',
  ...[
    { threadId: "original" }, { ...old, threadId: " " },
    { ...old, pending: 0 }, { ...old, pendingTurnId: "running" },
    { ...old, historyHash: 42 }, { ...old, runId: [] }, { ...old, nativeRoot: 5 },
    { ...old, requireSameThread: 0 }, { ...old, codexEdit: { prefixHash: "x" } },
    { ...old, claudeEdit: { prefixHash: "x", retained: null } },
    { ...old, codexRewind: { beforeTurnId: "t" } },
    { ...next, pendingTurnId: "t", codexRewind: { beforeTurnId: "t" } },
  ].map(value => JSON.stringify(value)),
];
for (const shared of [true, false]) {
  const directory = () => join(root, shared ? "conversation-threads" : "threads", "local");
  const load = () => shared ? store.loadConversationBinding("local", "chat", "p") : store.loadBinding("local", "chat");
  const save = (value: ThreadBinding) => shared
    ? store.saveConversationBinding("local", "chat", "p", value)
    : store.saveBinding("local", "chat", value);
  const scope = shared ? "project" : "legacy";
  it.each(invalid)(scope + " preserves invalid data on read and ordinary save %s", async bytes => {
    await save(old);
    const path = join(directory(), (await readdir(directory()))[0]!);
    await writeFile(path, bytes);
    await expect.soft(load()).rejects.toThrow(/checkpoint/);
    await expect.soft(save(next)).rejects.toThrow(/checkpoint/);
    expect(await readFile(path, "utf8")).toBe(bytes);
    await writeFile(path, JSON.stringify(old));
    expect(await load()).toEqual(old);
  });

  it(scope + " preserves the last committed state across failed replacement and restart", async () => {
    await save(old);
    rename.mockRejectedValueOnce(Object.assign(new Error("full"), { code: "ENOSPC" }));
    await expect(save(next)).rejects.toMatchObject({ code: "ENOSPC" });
    expect(await load()).toEqual(old);
    expect(await readdir(directory())).toHaveLength(1);
    store = new ConnectionStore(root);
    expect(await load()).toEqual(old);
    await save(next);
    expect(await load()).toEqual(next);
  });

  it(scope + " validates a new record before replacing good data", async () => {
    await save(old);
    await expect(save({ ...next, lastMessageId: "" })).rejects.toThrow(/checkpoint/);
    expect(await load()).toEqual(old);
  });
  it(scope + " retains opaque adapter fields and legacy checkpoints without hashes", async () => {
    for (const record of [old, { ...next, adapterState: { version: 4, payload: [null, "a"] } },
      { ...next, pendingTurnId: "in-progress" }, { ...old, pending: false }]) {
      await save(record);
      expect(await load()).toEqual(record);
    }
  });
}

it.each([{ pending: true }, { historyHash: "different" }, { runId: "other" },
  { lastTurnId: "changed" }, { lastMessageId: "other" }, { requireSameThread: true as const }])(
  "does not select a conflicting legacy checkpoint by directory order %j", async difference => {
    await store.saveBinding("local", "one", old);
    await store.saveBinding("local", "two", { ...old, ...difference });
    await expect(store.findLegacyConversationBinding("local", new Set(["old", "other"])))
      .rejects.toThrow(/Several Codex sessions/);
  });

it("accepts equivalent legacy copies and ignores independent inputs", async () => {
  await store.saveBinding("local", "one", old);
  await store.saveBinding("local", "two", { lastMessageId: "old", threadId: "original" });
  await store.saveBinding("local", "three", next);
  expect(await store.findLegacyConversationBinding("local", new Set(["old"]))).toEqual(old);
});

it("does not roll a pending checkpoint back to a corrupt predecessor", async () => {
  await store.saveBinding("local", "chat", next);
  await expect(store.restoreUnsent("local", "chat", { shared: false, workspace: undefined },
    next, { ...old, lastMessageId: "" })).rejects.toThrow(/checkpoint/);
  expect(await store.loadBinding("local", "chat")).toEqual(next);
});

it("isolates malformed legacy state with a known independent message ID", async () => {
  await store.saveBinding("local", "independent", next);
  const directory = join(root, "threads", "local");
  const path = join(directory, (await readdir(directory))[0]!);
  const invalid = JSON.stringify({ ...next, pending: 0 });
  await writeFile(path, invalid);
  await store.saveBinding("local", "current", old);
  expect(await store.findLegacyConversationBinding("local", new Set(["old"]))).toEqual(old);
  await expect(store.findLegacyConversationBinding("local", new Set(["new"]))).rejects.toThrow(/checkpoint/);
  expect(await readFile(path, "utf8")).toBe(invalid);
});

it("accepts matching roots with different path spellings", async () => {
  await store.saveBinding("local", "one", { ...old, nativeRoot: root });
  await store.saveBinding("local", "two", { ...old, nativeRoot: root + "/." });
  expect(await store.findLegacyConversationBinding("local", new Set(["old"]))).toMatchObject(old);
});

it.each(["request", "history", "acknowledged", "completed", "new owner", "account"] as const)(
  "does not roll back a stale recovery witness after a change to %s", async kind => {
    const target = { shared: true, project: "p" } as const;
    const record = { ...next, historyHash: "history-1", nativeRoot: root };
    await store.saveConversationBinding("local", "chat", "p", record);
    const observer = new ConnectionStore(root);
    const held = (await observer.loadConversationBinding("local", "chat", "p"))!;
    const winner = {
      ...record,
      ...({
        request: { lastMessageId: "other" }, history: { historyHash: "history-2" },
        acknowledged: { pendingTurnId: "accepted" }, completed: { pending: false },
        "new owner": { runId: "run-2" }, account: { nativeRoot: join(root, "other") },
      }[kind]),
    };
    const writer = new ConnectionStore(root);
    await writer.saveConversationBinding("local", "chat", "p", winner);
    await Promise.all([observer.restoreUnsent("local", "chat", target, held, old),
      store.restoreUnsent("local", "chat", target, held)]);
    expect(await new ConnectionStore(root).loadConversationBinding("local", "chat", "p")).toEqual(winner);
    if (kind === "new owner") {
      await writer.restoreUnsent("local", "chat", target, winner, old);
      expect(await observer.loadConversationBinding("local", "chat", "p")).toEqual(old);
    }
  },
);

it.each(["admit", "acknowledge", "complete", "restore"] as const)(
  "keeps the previous native receipt for every observer on a failed %s and permits one retry", async phase => {
    const current = phase === "admit" ? old : phase === "complete" ? { ...next, pendingTurnId: "sent" } : next;
    const desired = phase === "admit" ? next : phase === "restore" ? old
      : phase === "acknowledge" ? { ...next, pendingTurnId: "sent" } : { ...next, pending: false, lastTurnId: "sent" };
    const observer = new ConnectionStore(root);
    const read = (client: ConnectionStore) => client.loadConversationBinding("local", "chat", "p");
    const apply = () => phase === "restore"
      ? store.restoreUnsent("local", "chat", { shared: true, project: "p" }, next, old)
      : store.saveConversationBinding("local", "chat", "p", desired);
    await store.saveConversationBinding("local", "chat", "p", current);
    rename.mockRejectedValueOnce(Object.assign(new Error("full"), { code: "ENOSPC" }));
    await expect(apply()).rejects.toMatchObject({ code: "ENOSPC" });
    for (const client of [observer, store, new ConnectionStore(root)]) expect(await read(client)).toEqual(current);
    expect(await readdir(join(root, "conversation-threads", "local"))).toHaveLength(1);
    await apply();
    for (const client of [observer, store, new ConnectionStore(root)]) expect(await read(client)).toEqual(desired);
  },
);

it("preserves an unreadable legacy receipt during lookup, restore, and an unrelated write", async () => {
  await store.saveBinding("local", "chat", next);
  const directory = join(root, "threads", "local");
  const path = join(directory, (await readdir(directory))[0]!);
  const invalid = Buffer.from([0xff, 0, 0x7b, 0xc0, 0xae]);
  await writeFile(path, invalid);
  const fresh = new ConnectionStore(root);
  await expect(fresh.findLegacyConversationBinding("local", new Set(["new"]))).rejects.toThrow(/checkpoint/);
  await expect(fresh.restoreUnsent("local", "chat", { shared: false, workspace: undefined }, next, old))
    .rejects.toThrow(/checkpoint/);
  await expect(fresh.saveBinding("local", "chat", old)).rejects.toThrow(/checkpoint/);
  await store.saveBinding("local", "second", old);
  expect(await readFile(path)).toEqual(invalid);
  expect(await fresh.loadBinding("local", "second")).toEqual(old);
});

it.each([
  { nativeWorkspaceKey: "not-a-digest", requireSameThread: true as const },
  { nativeWorkspaceKey: "9".repeat(64) },
])("does not weaken a malformed native location on save (%j)", async location => {
  await store.saveConversationBinding("local", "chat", "p", old);
  await expect(store.saveConversationBinding("local", "chat", "p", { ...old, ...location }))
    .rejects.toThrow(/checkpoint/);
  expect(await store.loadConversationBinding("local", "chat", "p")).toEqual(old);
});
