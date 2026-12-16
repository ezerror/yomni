import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { ConversationRecordCreate } from "@yomni/contracts/conversation-records";
import { ConnectionStore } from "../src/connection-store";
import { ModelCliOwner } from "../src/owner";
import { sessionRecord } from "../src/session-history";

let root: string;
const signal = new AbortController().signal;
const projectId = "project";
const instances: ModelCliOwner[] = [];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "history-adopt-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", root);
  vi.stubEnv("KIMI_CODE_HOME", root);
});
afterEach(async () => {
  for (const owner of instances.splice(0)) owner.close();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

async function fixture(agent: "claude" | "kimi" = "claude") {
  const store = new ConnectionStore(root);
  const save = (adapterId: string) => store.save({
    name: adapterId, adapterId, authentication: "cli", executable: process.execPath, enabled: true, models: ["default"],
  });
  const { id: profileId } = await save(agent);
  const record = sessionRecord(agent, root, join(root, "original.jsonl"), "original", new Date(), {
    cwd: root, messages: [{ role: "user", text: "before" }, { role: "assistant", text: "done" }],
  });
  type Row = { id: string; projectId: string; deletedAt?: string; preferences: { modelSelection: { profileId: string } } };
  const rows = new Map<string, Row>();
  const options = { hideList: false, loseReply: false, barrier: undefined as (() => Promise<void>) | undefined };
  const create = vi.fn(async (method: string, input: ConversationRecordCreate) => {
    expect(method).toBe("create");
    await options.barrier?.();
    if (!input.id || rows.has(input.id)) throw new Error("identity already used");
    const row = {
      id: input.id, projectId: input.projectId!,
      preferences: { modelSelection: { profileId: input.initial!.preferences!.modelSelection!.profileId as string } },
    };
    rows.set(input.id, row);
    if (options.loseReply) throw new Error("reply lost");
    return row;
  });
  const open = () => {
    const owner = new ModelCliOwner({
      storagePath: root, pluginId: "yomni.model-cli", signal, services: {
        recordsWrite: { call: create },
        recordsQuery: { call: async (method: string, input: { id: string; includeDeleted?: boolean }) => {
          const visible = (row?: Row) => row && (!row.deletedAt || input.includeDeleted);
          if (method === "list") return options.hideList ? [] : [...rows.values()].filter(visible);
          const row = rows.get(input.id);
          return visible(row) ? row : null;
        } },
      },
    } as unknown as PluginContext);
    instances.push(owner);
    return owner;
  };
  const context = {
    projectId, signal, workspacePath: root,
    workspaces: [{ path: root, projectId, projectName: "History" }],
  };
  const resume = (owner = open(), source = record) => owner.openHistoryChat(source, true, context);
  const binding = (id: string) => store.loadConversationBinding(profileId, id, projectId);
  return { store, rows, record, profileId, options, resume, save, create, binding, open };
}

it.each(["claude", "kimi"] as const)("ignores a lost %s creation reply and reopens the exact saved chat on restart", async agent => {
  const f = await fixture(agent);
  f.options.loseReply = true;
  const id = await f.resume();
  const original = await f.binding(id);
  expect(original).toMatchObject({ threadId: "original", requireSameThread: true });
  expect(await f.resume()).toBe(id);
  f.options.hideList = true;
  expect(await f.resume()).toBe(id);
  expect(f.create).toHaveBeenCalledOnce();
  expect(await f.binding(id)).toEqual(original);
});

it.each(["thread", "account", "provider", "project", "missing"] as const)(
  "never returns a deterministic chat with a different pinned %s on restart", async kind => {
    const f = await fixture();
    const id = await f.resume();
    const row = f.rows.get(id)!;
    const initial = (await f.binding(id))!;
    if (kind === "provider") row.preferences.modelSelection.profileId = (await f.save("kimi")).id;
    if (kind === "missing") row.preferences.modelSelection.profileId = "missing";
    if (kind === "project") row.projectId = "other";
    if (kind === "account" || kind === "thread")
      await f.store.saveConversationBinding(f.profileId, id, projectId,
        { ...initial, ...(kind === "account" ? { nativeRoot: join(root, "other") } : { threadId: "other" }) });
    const observed = await f.binding(id);
    f.options.hideList = true;
    await expect(f.resume()).rejects.toThrow();
    expect(f.create).toHaveBeenCalledOnce();
    expect(await f.binding(id)).toEqual(observed);
  },
);

it.each(["pending", "acknowledged", "settled"] as const)(
  "keeps a deleted chat's %s checkpoint unchanged when history is reopened", async stage => {
    const f = await fixture();
    const id = await f.resume();
    const saved = {
      ...(await f.binding(id))!, runId: "later", lastMessageId: "newer",
      ...(stage !== "settled" && { pending: true }),
      ...(stage === "acknowledged" && { pendingTurnId: "accepted" }),
    };
    await f.store.saveConversationBinding(f.profileId, id, projectId, saved);
    f.rows.get(id)!.deletedAt = new Date().toISOString();
    await expect(f.resume()).rejects.toThrow();
    expect(await f.binding(id)).toEqual(saved);
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.rows.size).toBe(1);
    expect(f.rows.get(id)?.deletedAt).toBeTruthy();
  },
);

it.each(["claude", "kimi"] as const)("refuses duplicate %s bindings in either list order and keeps both checkpoints", async agent => {
  const f = await fixture(agent);
  const id = await f.resume();
  const first = (await f.binding(id))!;
  const second = { ...first, pending: true, runId: "next", lastMessageId: "later" };
  await f.store.saveConversationBinding(f.profileId, "duplicate", projectId, second);
  const row = f.rows.get(id)!;
  f.rows.set("duplicate", { ...row, id: "duplicate" });
  for (let i = 0; i < 2; i++) {
    await expect(f.resume()).rejects.toThrow();
    f.rows.delete(id);
    f.rows.set(id, row);
  }
  expect(f.create).toHaveBeenCalledOnce();
  expect(await f.binding(id)).toEqual(first);
  expect(await f.binding("duplicate")).toEqual(second);
  f.rows.delete("duplicate");
  expect(await f.resume()).toBe(id);
});

it("admits just one native adoption across competing owners and reopens the winner after release", async () => {
  const f = await fixture();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.options.barrier = async () => {
    started.resolve();
    await release.promise;
  };
  const first = f.resume();
  await started.promise;
  try {
    f.options.barrier = undefined;
    await expect(f.resume()).rejects.toThrow();
  } finally {
    release.resolve();
    await first;
  }
  const id = await first;
  expect(await f.resume()).toBe(id);
  expect(f.create).toHaveBeenCalledOnce();
  expect(f.rows.size).toBe(1);
});

it.each(["changed", "pending", "settled"] as const)(
  "does not overwrite a %s receipt while the corresponding chat cannot be read", async state => {
    const f = await fixture();
    const id = await f.resume();
    const observed = {
      ...(await f.binding(id))!,
      ...(state === "changed" ? { threadId: "elsewhere" } : { runId: "later", pending: state === "pending" }),
    };
    await f.store.saveConversationBinding(f.profileId, id, projectId, observed);
    f.rows.delete(id);
    await expect(f.resume()).rejects.toThrow();
    expect(await f.binding(id)).toEqual(observed);
    expect(f.create).toHaveBeenCalledOnce();
  },
);

it("checks a competing creator's actual profile before accepting an ambiguous creation failure", async () => {
  const f = await fixture();
  const other = await f.save("kimi");
  f.options.barrier = async () => {
    const input = f.create.mock.calls[0]![1];
    f.rows.set(input.id!, { id: input.id!, projectId, preferences: { modelSelection: { profileId: other.id } } });
  };
  await expect(f.resume()).rejects.toThrow();
  expect(f.create).toHaveBeenCalledOnce();
  expect(f.rows.size).toBe(1);
  expect([...f.rows.values()][0]?.preferences.modelSelection.profileId).toBe(other.id);
});

it.each(["claude", "kimi"] as const)("reuses the committed %s chat when the next import proposes a different key", async agent => {
  const f = await fixture(agent);
  const id = await f.resume();
  const expected = await f.binding(id);
  const renamed = { ...f.record, entry: { ...f.record.entry, key: "reindexed-key" } };
  expect(await f.resume(f.open(), renamed)).toBe(id);
  expect(f.create).toHaveBeenCalledOnce();
  expect(await f.binding(id)).toEqual(expected);
  expect([...f.rows.keys()]).toEqual([id]);
});
