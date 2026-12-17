import { zstdCompressSync } from "node:zlib";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { ConversationRecordCreate } from "@yomni/contracts/conversation-records";
import type { ModelRequest } from "@yomni/contracts";
import type { ConnectionAdapter, RuntimePorts } from "../src/adapter";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";
import { ModelCliOwner } from "../src/owner";
import { scanSessionHistory, sessionRecord } from "../src/session-history";

let root: string;
const signal = new AbortController().signal;
const projectId = "project";
const instances: ModelCliOwner[] = [];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "history-adopt-"));
  vi.stubEnv("CODEX_HOME", root);
  vi.stubEnv("CLAUDE_CONFIG_DIR", root);
  vi.stubEnv("KIMI_CODE_HOME", root);
});
afterEach(async () => {
  for (const owner of instances.splice(0)) owner.close();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

async function fixture(agent: "claude" | "kimi" | "codex" = "claude") {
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
      id: input.id, projectId: input.projectId!, messages: input.initial?.messages ?? [],
      preferences: { modelSelection: { profileId: input.initial!.preferences!.modelSelection!.profileId as string } },
    };
    rows.set(input.id, row);
    if (options.loseReply) throw new Error("reply lost");
    return row;
  });
  const open = (media: Record<string, unknown> = {}) => {
    const owner = new ModelCliOwner({
      storagePath: root, pluginId: "yomni.model-cli", signal, services: {
        ...media,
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

const original = "01a17c7f-6f58-7a73-b87a-a8702ff2da17";
const fresh = "01a17c7f-6f58-7a73-b87a-a8702ff2da18";
const day = "2026-07-20T10-00-00";
function historyText(id: string, question = "start", later = false) {
  const turn = (turn_id: string, message: string) => [
    {type:"turn_context",payload:{turn_id,model:"default"}},
    {type:"event_msg",payload:{type:"user_message",turn_id,message}},
    {type:"event_msg",payload:{type:"agent_message",turn_id,message:"answer"}},
    {type:"event_msg",payload:{type:"task_complete",turn_id}},
  ];
  return [
    {type:"session_meta",payload:{id,cwd:root}},
    ...turn("t1",question), ...(later ? turn("t2","second") : []),
  ].map(record => JSON.stringify(record)).join("\n") + "\n";
}
async function putRollout(home: string, id: string, text: string, archive = false) {
  const dir = archive ? join(home, "archived_sessions") : join(home, "sessions", "2026", "07", "20");
  await mkdir(dir,{recursive:true});
  const file = join(dir, "rollout-" + day + "-" + id + ".jsonl" + (archive ? ".zst" : ""));
  await writeFile(file, archive ? zstdCompressSync(Buffer.from(text)) : text);
  return file;
}
async function scanned(home: string, id: string) {
  const result = await scanSessionHistory(signal, root, {CODEX_HOME: home}, new Set(["codex"]));
  const record = result.records.find(row => row.id === id);
  if (!record) throw new Error("Missing history");
  return record;
}

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const picture = { type: "image", image_url: "data:image/png;base64," + png };

it.each([true, false])("does not truncate a native import when an earlier header arrives last (paginated=%s)", async paginated => {
  const f = await fixture("codex");
  const context = (turn_id: string) => ({ type: "turn_context", payload: { turn_id, model: "model-" + turn_id } });
  const item = (turn_id: string, role: "user" | "assistant") => {
    const id = "same-" + role;
    const content = [{ type: "text", text: role + "-" + turn_id }];
    return paginated
      ? { type: "event_msg", payload: { type: "item_completed", turn_id,
          item: { type: role === "user" ? "UserMessage" : "AgentMessage", id, content } } }
      : { type: "response_item", payload: { type: "message", role, id, content } };
  };
  const rows = [
    { type: "session_meta", payload: { id: original, cwd: root, history_mode: paginated ? "paginated" : "full" } },
    ...["old", "current"].flatMap(id => [context(id), item(id, "user"), item(id, "assistant")]),
    context("old"),
    ...(paginated ? [item("old", "user"), item("old", "assistant")] : []),
    { type: "event_msg", payload: { type: "token_count", turn_id: "old", model: "old-late" } },
  ];
  await putRollout(root, original, rows.map((row, ordinal) => JSON.stringify({ ...row, ordinal })).join("\n") + "\n");
  const record = await scanned(root, original);
  const id = await f.resume(f.open(), record);
  const saved = f.create.mock.calls[0]![1].initial!.messages!;
  expect(saved.map(m => m.content)).toEqual(["user-old", "assistant-old", "user-current", "assistant-current"]);
  expect((await f.binding(id))?.lastTurnId).toBe("current");
  expect(record.entry).toMatchObject({ model: "model-current", messageCount: 4, preview: "assistant-current" });
  expect(record.messages.map(m => m.text)).toEqual(saved.map(m => m.content));
});

async function imageHistory(content: object[], paginated: boolean) {
  const rows = [
    { type: "session_meta", payload: { id: original, cwd: root, history_mode: paginated ? "paginated" : "full" } },
    { type: "event_msg", payload: { type: "task_started", turn_id: "turn" } },
    ...(paginated ? [
      { type: "event_msg", payload: { type: "item_completed", turn_id: "turn",
        item: { type: "UserMessage", id: "question", content } } },
    ] : [
      { type: "turn_context", payload: { turn_id: "turn", model: "default" } },
      { type: "response_item", payload: { type: "message", role: "user", id: "question", content } },
    ]),
    { type: "event_msg", payload: { type: "turn_aborted", turn_id: "turn", reason: "interrupted" } },
  ];
  await putRollout(root, original, rows.map((row, ordinal) => JSON.stringify({ ...row, ordinal })).join("\n") + "\n");
  return scanned(root, original);
}

it.each([true, false])("adopts an image-only Codex turn once without putting image data in search or the receipt (paginated=%s)", async paginated => {
  const f = await fixture("codex");
  const record = await imageHistory([picture], paginated);
  expect(record.messages).toEqual([{ role: "user", text: "[Image #1]" }]);
  expect(JSON.stringify(record)).not.toContain(png);
  const file = { id: "photo", name: "image-1.png", mimeType: "image/png", size: Buffer.from(png, "base64").length };
  const upload = vi.fn(async () => [file]);
  const inspect = vi.fn(async () => ({ empty: false }));
  const media = { imageCodec: { call: inspect }, attachmentUploads: { call: upload } };
  f.options.loseReply = true;
  const id = await f.resume(f.open(media), record);
  expect(await f.resume(f.open(media), record)).toBe(id);
  expect(inspect).toHaveBeenCalledOnce();
  expect(upload).toHaveBeenCalledExactlyOnceWith("uploadMany", {
    files: [{ name: file.name, bytes: new Uint8Array(Buffer.from(png, "base64")), mimeType: file.mimeType }],
  }, expect.objectContaining({ projectId }));
  const saved = f.create.mock.calls[0]![1].initial!.messages!;
  expect(saved).toMatchObject([
    { id: "codex-question", role: "user", attachmentRefs: [file.id], metadata: { native: { attachments: [file] } } },
    { role: "assistant", metadata: { native: { runInterruption: { startMessageId: "codex-question" } } } },
  ]);
  expect((await f.binding(id))?.lastMessageId).toBe("codex-question");
  expect(JSON.stringify([saved, await f.binding(id)])).not.toContain(png);
});

it.each([true, false])("keeps a local image reference as a marker without reading a log-provided path (text=%s)", async withText => {
  const f = await fixture("codex");
  const content = withText ? [{ type: "text", text: "What changed?" }] : [];
  const record = await imageHistory([...content,
    { type: "local_image", path: "/private/screenshot.png" },
    { type: "image", image_url: "https://example.invalid/secret.png" },
  ], true);
  const upload = vi.fn();
  await f.resume(f.open({ attachmentUploads: { call: upload } }), record);
  expect(upload).not.toHaveBeenCalled();
  const saved = f.create.mock.calls[0]![1].initial!.messages!;
  expect(saved[0]).toMatchObject({ role: "user", content: withText ? "What changed?" : "[Image #1] [Image #2]" });
  expect(JSON.stringify([record, saved])).not.toMatch(/private|secret|example\.invalid/);
});

it("retains the original numbering when an embedded image accompanies a local reference", async () => {
  const f = await fixture("codex");
  const record = await imageHistory([{ type: "localImage", path: "/private/local.png" }, picture], true);
  const file = { id: "asset", name: "image-2.png", size: Buffer.from(png, "base64").length, mimeType: "image/png" };
  const upload = vi.fn(async () => [file]);
  await f.resume(f.open({ imageCodec: { call: async () => ({ empty: false }) }, attachmentUploads: { call: upload } }), record);
  expect(upload).toHaveBeenCalledExactlyOnceWith("uploadMany", {
    files: [expect.objectContaining({ name: file.name })],
  }, expect.any(Object));
  const saved = f.create.mock.calls[0]![1].initial!.messages!;
  expect(saved[0]).toMatchObject({ content: "[Image #1] [Image #2]", attachmentRefs: [file.id] });
  expect(JSON.stringify([record, saved])).not.toMatch(/private|base64/);
});

it.each([
  ["decoder", "decode", "UNSUPPORTED_ATTACHMENT"],
  ["bad bytes", "decode", "UNSUPPORTED_ATTACHMENT"],
  ["upload", "upload", "ENOSPC"],
  ["incomplete", "upload", "ATTACHMENT_UNAVAILABLE"],
  ["no storage", "upload", "ATTACHMENT_UNAVAILABLE"],
  ["absent", "decode", "UNAVAILABLE"],
] as const)("keeps an interrupted image-only turn when the Codex image provider fails (%s)", async (failure, stage, code) => {
  const f = await fixture("codex");
  const record = await imageHistory([
    failure === "bad bytes" ? { type: "image", image_url: "data:image/png;base64,YWJj" } : picture,
  ], true);
  const report = vi.fn(async () => undefined);
  const upload = vi.fn(async () => {
    if (failure === "incomplete") return [];
    throw Object.assign(new Error("private failure"), { code: "ENOSPC" });
  });
  const media = failure === "absent" ? {} : {
    imageCodec: { call: async () => ({ empty: failure === "decoder" }) },
    ...(failure === "no storage" ? {} : { attachmentUploads: { call: upload } }),
  };
  const id = await f.resume(f.open({ ...media, diagnostics: { call: report } }), record);
  expect(upload).toHaveBeenCalledTimes(failure === "upload" || failure === "incomplete" ? 1 : 0);
  expect(report).toHaveBeenCalledWith("record", expect.objectContaining({
    level: "warn", operation: "cli.codex.history.image." + stage, code,
  }), { sessionId: id });
  expect(JSON.stringify(report.mock.calls)).not.toMatch(/base64|private|iVBOR/);
  const saved = f.create.mock.calls[0]![1].initial!.messages!;
  expect(saved[0]).toMatchObject({ id: "codex-question", role: "user", content: "[Image #1]" });
  expect(JSON.stringify(saved)).not.toContain(png);
  expect((await f.binding(id))?.lastMessageId).toBe("codex-question");
});

it.each(["original", "upper-case home", "upper-case UUID"] as const)(
  "never brings a deleted Codex chat back from a compressed archive (%s)", async spelling => {
    const f = await fixture("codex");
    const plain = await putRollout(root,original,historyText(original));
    const before = await scanned(root,original);
    const id = await f.resume(f.open(),before);
    const receipt = await f.binding(id);
    expect(receipt?.threadId).toBe(original);
    f.rows.get(id)!.deletedAt = new Date().toISOString();
    for (const owner of instances.splice(0)) owner.close();
    const native = spelling === "upper-case UUID" ? original.toUpperCase() : original;
    await putRollout(root,native,historyText(native),true);
    await unlink(plain);
    await putRollout(root,fresh,historyText(fresh,"different"));
    const home = spelling === "original" || process.platform !== "win32" ? root : root.toUpperCase();
    vi.stubEnv("CODEX_HOME", home);
    const after = await scanned(home,native);
    expect(after.path).toMatch(/\.zst$/);
    await expect(f.resume(f.open(),after)).rejects.toThrow(/no longer linked/);
    expect(f.rows.get(id)?.deletedAt).toBeTruthy();
    expect(await f.binding(id)).toEqual(receipt);
    const sibling = await f.resume(f.open(),await scanned(home,fresh));
    expect(sibling).not.toBe(id);
    expect((await f.binding(sibling))?.threadId).toBe(fresh);
    expect(f.create).toHaveBeenCalledTimes(2);
    expect(f.rows.size).toBe(2);
  },
);

it.each(["older", "different", "same"])("refuses a Codex restart into an %s rollout in a different home", async version => {
  const f = await fixture("codex");
  const other = join(root,"other account");
  const source = historyText(original,"start",true);
  const target = historyText(original,version === "different" ? "another" : "start",version !== "older");
  const from = await putRollout(root, original, source);
  const to = await putRollout(other, original, target);
  const selected = await scanned(root, original);
  const id = await f.resume(f.open(),selected);
  const receipt = await f.binding(id);
  vi.stubEnv("CODEX_HOME",other);
  await expect(f.resume(f.open(),selected)).rejects.toThrow(/original workspace/);
  expect(f.create).toHaveBeenCalledOnce();
  expect(await f.binding(id)).toEqual(receipt);
  expect(await readFile(from,"utf8")).toBe(source);
  expect(await readFile(to,"utf8")).toBe(target);
});

it.each(["first","last"])("retains the live chat when it has a deleted twin listed %s",async order => {
  const f = await fixture();
  const id = await f.resume();
  const row = f.rows.get(id)!;
  const saved = (await f.binding(id))!;
  await f.store.saveConversationBinding(f.profileId,"purged",projectId,saved);
  f.rows.set("purged",{...row,id:"purged",deletedAt:new Date().toISOString()});
  if (order === "first") {
    f.rows.delete(id);
    f.rows.set(id,row);
  }
  expect(await f.resume()).toBe(id);
  expect(f.create).toHaveBeenCalledOnce();
  expect(await f.binding("purged")).toEqual(saved);
});

it("allows a different native home to use its own thread after a previous chat was deleted", async () => {
  const f = await fixture("codex");
  const other = join(root,"another home");
  await putRollout(root,original,historyText(original));
  const id = await f.resume(f.open(),await scanned(root,original));
  f.rows.get(id)!.deletedAt = new Date().toISOString();
  const previous = await f.binding(id);
  vi.stubEnv("CODEX_HOME",other);
  await putRollout(other,original,historyText(original,"different"));
  const next = await f.resume(f.open(),await scanned(other,original));
  expect(next).not.toBe(id);
  expect(f.rows.get(id)?.deletedAt).toBeTruthy();
  expect(await f.binding(id)).toEqual(previous);
  expect((await f.binding(next))?.nativeRoot).toBe(other);
  expect(f.create).toHaveBeenCalledTimes(2);
});

async function pinned(agent: "claude" | "codex" | "kimi") {
  const f = await fixture(agent);
  const sessionId = await f.resume() as ModelRequest["sessionId"];
  const dispatch = vi.fn();
  const diagnostic = vi.fn();
  const open = async (workspacePath: string, source = "project", restore = false, current = workspacePath) => {
    const adapter = {
      descriptor: { id: agent },
      runtime(_connection: unknown, _input: unknown, ports: RuntimePorts) {
        return { async *run() {
          const prior = await ports.load(sessionId);
          dispatch(prior?.threadId);
          const receipt = { threadId: "original", lastMessageId: "new", requireSameThread: true as const, runId: "next" };
          const pending = { ...receipt, pending: true };
          await ports.save(sessionId, pending);
          if (restore) await ports.restoreUnsent?.(sessionId, pending, prior);
          else await ports.save(sessionId, receipt);
          yield { type: "completed" };
        } };
      },
    } as unknown as ConnectionAdapter;
    const service = new ConnectionService(new ConnectionStore(root), async () => {}, [adapter]);
    service.diagnostic = diagnostic;
    service.conversationWorkspace = async () => ({
      projectId, sessionId, path: current, source: source as "project" | "resource",
    });
    try {
      const runtime = await service.runtime(f.profileId, {
        sessionId, projectId, workspacePath, content: "next",
        selection: { profileId: f.profileId, model: "default", reasoningEffort: "none" },
      });
      for await (const _ of runtime.run({
        workspacePath, sessionId, projectId, runId: "new-operation" as ModelRequest["runId"],
        signal, tools: [], messages: [],
      })) { /* Drain the fixture adapter. */ }
    } finally { service.close(); }
  };
  return { ...f, sessionId, dispatch, diagnostic, run: open };
}

it.each(["claude", "codex", "kimi"] as const)(
  "keeps a pinned %s history in its original location through an unsent retry, completion and reopen", async agent => {
    const f = await pinned(agent);
    const before = await f.binding(f.sessionId);
    await f.run(root, "project", true);
    expect(await f.binding(f.sessionId)).toEqual(before);
    await f.run(join(root, "."));
    const after = await f.binding(f.sessionId);
    expect(after).toMatchObject({ lastMessageId: "new", requireSameThread: true });
    await expect(f.run(join(root, "another"))).rejects.toThrow("CLI_WORKSPACE_CHANGED");
    expect(await f.binding(f.sessionId)).toEqual(after);
    expect(f.dispatch.mock.calls).toEqual([["original"], ["original"]]);
    expect(f.diagnostic).toHaveBeenCalledWith(expect.objectContaining({
      operation: "cli." + agent + ".preflight", code: "CLI_WORKSPACE_CHANGED",
    }), f.sessionId);
    expect(JSON.stringify(f.diagnostic.mock.calls)).not.toContain("another");
  },
);

it.each(["workspace kind", "project path", "WSL", "SSH"] as const)(
  "refuses to move a linked CLI history to another %s even on a new operation", async destination => {
    const f = await pinned("claude");
    const original = await f.binding(f.sessionId);
    const workspace = destination === "WSL" ? "//wsl.localhost/yomni-fixture/home"
      : destination === "SSH" ? "ssh://fixture/project"
      : destination === "project path" ? join(root, "elsewhere") : root;
    await expect(f.run(workspace, destination === "workspace kind" ? "resource" : "project"))
      .rejects.toThrow("CLI_WORKSPACE_CHANGED");
    expect(f.dispatch).not.toHaveBeenCalled();
    expect(await f.binding(f.sessionId)).toEqual(original);
    await f.run(root);
    expect(f.dispatch).toHaveBeenCalledExactlyOnceWith("original");
  },
);

it("rechecks the actual workspace after selection even when the pending request still names the original folder", async () => {
  const f = await pinned("codex");
  const before = await f.binding(f.sessionId);
  await expect(f.run(root, "project", false, join(root, "moved"))).rejects.toThrow("CLI_WORKSPACE_CHANGED");
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(await f.binding(f.sessionId)).toEqual(before);
});
