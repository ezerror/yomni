import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  appendFile,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePluginManifest, PluginRuntime } from "@yomni/plugin-host";
import type { PluginContext } from "@yomni/contracts/plugin";
import {
  CONVERSATION_RECORDS_OWNER,
  CONVERSATION_RECORDS_QUERY,
  CONVERSATION_RECORDS_WRITE,
  type ConversationRecordSnapshot,
} from "@yomni/contracts/conversation-records";
import { activate } from "../src/index";
import manifest from "../yomni-manifest.json";
import { ConversationRecordStore, commitInput } from "../src/record-store";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    appendFile: vi.fn(actual.appendFile),
    open: vi.fn(actual.open),
  };
});

const directories: string[] = [];
const stores: ConversationRecordStore[] = [];
async function directory() {
  const root = await mkdtemp(join(tmpdir(), "yomni-conversation-records-"));
  directories.push(root);
  return root;
}
async function store(root = "") {
  const value = new ConversationRecordStore(root || (await directory()));
  stores.push(value);
  await value.initialize();
  return value;
}
const message = (id: string, content = "message") => ({
  id,
  role: "user" as const,
  content,
  createdAt: new Date().toISOString(),
});

afterEach(async () => {
  await Promise.allSettled(stores.splice(0).map((value) => value.close()));
  for (const root of directories.splice(0))
    await rm(root, { recursive: true, force: true });
});

it("reads bounded legacy tool text without dropping Unicode or changing the record", async () => {
  const root = await directory();
  const records = await store(root);
  const content = "x".repeat(65535) + "😀" + "after" + "y".repeat(512 * 1024);
  const record = await records.create({ initial: { messages: [
    message("user"), { ...message("command", content), role: "tool" },
  ] } });
  await records.close();
  const reopened = await store(root);
  expect(await reopened.getSummary(record.id)).not.toHaveProperty("messages");
  expect((await reopened.getForDisplay(record.id))?.messages[1]).toMatchObject({
    content: content.slice(0, 4096), toolOutputLength: content.length,
  });
  expect(await reopened.readToolOutput(record.id, "user", 0)).toBeNull();
  expect(await reopened.readToolOutput(record.id, "command", 65536)).toBeNull();
  const page = await reopened.readToolOutput(record.id, "command", 0);
  expect(page?.nextOffset).toBe(65535);
  let recovered = page!.text;
  for (let offset = page!.nextOffset; offset !== null;) {
    const next = (await reopened.readToolOutput(record.id, "command", offset))!;
    recovered += next.text;
    offset = next.nextOffset;
  }
  expect(recovered).toBe(content);
  expect((await reopened.get(record.id))?.messages[1]?.content).toBe(content);
});

it("persists standalone records, drafts, messages, references and producer events at one commit cursor", async () => {
  const records = await store();
  const changes: number[] = [];
  records.subscribe((change) => changes.push(change.cursor));
  const first = await records.create({ title: "Independent conversation" });
  expect(first).not.toHaveProperty("projectId");
  expect(first).not.toHaveProperty("run");
  const next = await records.commit({
    id: first.id,
    expectedRevision: first.revision,
    appendMessages: [{ ...message("one"), attachmentRefs: ["message-file"] }],
    draft: { content: "unsent", attachmentRefs: ["draft-file"] },
    attachmentRefs: ["reference-file"],
    events: [{ type: "producer/result", payload: { status: "completed" } }],
  });
  expect(next.revision).toBe(2);
  expect(next.cursor).toBe(2);
  expect(new Set(next.attachmentRefs)).toEqual(
    new Set(["message-file", "draft-file", "reference-file"]),
  );
  const firstPage = await records.events(first.id, 0, 1);
  expect(firstPage.nextCursor).toBe(1);
  expect(firstPage.hasMore).toBe(true);
  const secondPage = await records.events(first.id, firstPage.nextCursor);
  expect(secondPage.events[0]?.events).toEqual([
    { type: "producer/result", payload: { status: "completed" } },
  ]);
  expect(secondPage.hasMore).toBe(false);
  expect(changes).toEqual([1, 2]);
  expect((await records.list({ projectId: null }))[0]?.id).toBe(first.id);
});

it("atomically creates initial content and producer events at a single creation cursor", async () => {
  const root = await directory();
  const records = await store(root);
  const first = await records.create({
    title: "First durable message",
    initial: {
      messages: [{ ...message("first"), attachmentRefs: ["message-ref"] }],
      draft: { content: "next", attachmentRefs: ["draft-ref"] },
      attachmentRefs: ["extra-ref"],
      preferences: { presentation: { custom: true } },
      events: [{ type: "workflow/created", payload: { first: true } }],
    },
  });
  expect(first).toMatchObject({
    revision: 1,
    cursor: 1,
    messages: [{ id: "first" }],
    draft: { content: "next" },
  });
  expect(new Set(first.attachmentRefs)).toEqual(
    new Set(["message-ref", "draft-ref", "extra-ref"]),
  );
  expect((await records.events(first.id)).events).toMatchObject([
    { kind: "created", cursor: 1, events: [{ type: "workflow/created" }] },
  ]);
  expect(
    (await readFile(join(root, `${first.id}.jsonl`), "utf8"))
      .trim()
      .split("\n"),
  ).toHaveLength(1);
  expect(first).not.toHaveProperty("operation");
  await records.close();
  expect(await (await store(root)).get(first.id)).toEqual(first);
});

it("never leaves an empty record when the initial content append fails before the first durable frame", async () => {
  const root = await directory();
  const records = await store(root);
  const id = randomUUID();
  const changes: unknown[] = [];
  records.subscribe((change) => changes.push(change));
  vi.mocked(appendFile).mockRejectedValueOnce(
    new Error("Initial append failed"),
  );
  await expect(
    records.create({ id, initial: { messages: [message("first")] } }),
  ).rejects.toThrow("Initial append failed");
  expect(changes).toEqual([]);
  await records.close().catch(() => {});
  const reopened = await store(root);
  expect(await reopened.list()).toEqual([]);
  expect(await reopened.get(id)).toBeNull();
});

it("serializes compare-and-swap commits and publishes only the winning durable change", async () => {
  const records = await store();
  const first = await records.create({});
  const changes: number[] = [];
  records.subscribe((change) => changes.push(change.revision));
  const results = await Promise.allSettled([
    records.commit({
      id: first.id,
      expectedRevision: first.revision,
      appendMessages: [message("one")],
    }),
    records.commit({
      id: first.id,
      expectedRevision: first.revision,
      appendMessages: [message("two")],
    }),
  ]);
  expect(results.map((value) => value.status)).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect(
    (await records.get(first.id))?.messages.map((value) => value.id),
  ).toEqual(["one"]);
  expect(changes).toEqual([2]);
  await expect(
    records.commit({
      id: first.id,
      expectedRevision: 2,
      appendMessages: [message("one")],
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await records.get(first.id))?.revision).toBe(2);
});

it("keeps the last durable revision available when the append could not open the file", async () => {
  const root = await directory();
  const records = await store(root);
  const session = await records.create({});
  const changes: number[] = [];
  records.subscribe((event) => changes.push(event.cursor));
  const commit = {
    id: session.id,
    expectedRevision: session.revision,
    operationId: randomUUID(),
    appendMessages: [message("answer")],
  };
  const busy = Object.assign(new Error("File locked"), {
    code: "EBUSY",
    syscall: "open",
  });
  vi.mocked(open).mockRejectedValueOnce(busy);
  await expect(records.commit(commit)).rejects.toBe(busy);
  expect(changes).toEqual([]);
  expect(await records.get(session.id)).toEqual(session);
  expect(await records.list()).toHaveLength(1);
  expect(await records.operation(session.id, commit.operationId)).toBeNull();
  await records.commit(commit);
  await records.commit(commit);
  expect(changes).toEqual([2]);
  await records.close();
  expect((await (await store(root)).get(session.id))?.messages).toEqual(
    commit.appendMessages,
  );
});

it("requires recovery if a failed write may already have appended a complete frame", async () => {
  const root = await directory();
  const records = await store(root);
  const session = await records.create({});
  const commit = {
    id: session.id,
    expectedRevision: session.revision,
    operationId: randomUUID(),
    appendMessages: [message("uncertain")],
  };
  const io = Object.assign(new Error("Lost acknowledgement"), { code: "EIO" });
  const fs = await vi.importActual<typeof import("node:fs/promises")>(
    "node:fs/promises",
  );
  vi.mocked(appendFile).mockImplementationOnce(async (...args) => {
    await fs.appendFile(...args);
    throw io;
  });
  await expect(records.commit(commit)).rejects.toBe(io);
  await expect(records.commit(commit)).rejects.toMatchObject({
    code: "CORRUPT",
  });
  await expect(records.close()).rejects.toBeInstanceOf(AggregateError);
  const reopened = await store(root);
  expect((await reopened.commit(commit)).messages).toEqual(commit.appendMessages);
  expect((await reopened.events(session.id)).events).toHaveLength(2);
});

it("replays an idempotent prepared commit receipt without duplicating content after restart", async () => {
  const root = await directory();
  const records = await store(root);
  const created = await records.create({});
  const operationId = randomUUID();
  const commit = {
    id: created.id,
    expectedRevision: 1,
    operationId,
    appendMessages: [message("terminal")],
  };
  const first = await records.commit(commit);
  expect(first.operation).toEqual({ operationId, revision: 2, cursor: 2 });
  await records.commit({
    id: created.id,
    expectedRevision: 2,
    patch: { title: "Later edit" },
  });
  await records.close();
  const reopened = await store(root);
  const replayed = await reopened.commit(commit);
  expect(replayed.revision).toBe(3);
  expect(replayed.operation).toEqual(first.operation);
  expect(
    (await reopened.commit({ ...commit, expectedRevision: 3 })).operation,
  ).toEqual(first.operation);
  expect(replayed.messages).toHaveLength(1);
  expect((await reopened.events(created.id)).events).toHaveLength(3);
  expect(await reopened.operation(created.id, operationId)).toEqual(
    first.operation,
  );
  await expect(
    reopened.commit({ ...commit, appendMessages: [message("different")] }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});

it("stores provider-independent choices while refusing a run-state property in record preferences", async () => {
  const records = await store();
  const first = await records.create({});
  const next = await records.commit({
    id: first.id,
    expectedRevision: 1,
    patch: {
      preferences: {
        modelSelection: { model: "not-installed" },
        executorSelection: { id: "not-installed" },
        goalObjective: "Write a report",
        references: { workspace: { id: "external-reference" } },
      },
    },
  });
  expect(next.preferences.modelSelection).toEqual({ model: "not-installed" });
  expect(next).not.toHaveProperty("run");
  expect(() =>
    commitInput.parse({
      id: first.id,
      expectedRevision: 2,
      patch: { preferences: { run: { status: "running" } } },
    }),
  ).toThrow();
});

it("replays its own log and treats project association as a removable reference", async () => {
  const root = await directory();
  const records = await store(root);
  const first = await records.create({
    title: "Saved",
    projectId: "a-project-that-is-not-installed",
  });
  await records.commit({
    id: first.id,
    expectedRevision: 1,
    appendMessages: [message("one")],
    draft: { content: "draft", attachmentRefs: [] },
  });
  await records.close();
  const reopened = await store(root);
  expect((await reopened.get(first.id))?.draft?.content).toBe("draft");
  expect((await reopened.get(first.id))?.messages).toHaveLength(1);
  const unassociated = await reopened.commit({
    id: first.id,
    expectedRevision: 2,
    patch: { projectId: null },
  });
  expect(unassociated).not.toHaveProperty("projectId");
  expect(
    await reopened.list({ projectId: "a-project-that-is-not-installed" }),
  ).toEqual([]);
  expect(await reopened.list({ projectId: null })).toHaveLength(1);
});

it("reports released attachment references after committed content changes without deleting shared bytes", async () => {
  const records = await store();
  const first = await records.create({});
  await records.commit({
    id: first.id,
    expectedRevision: 1,
    appendMessages: [{ ...message("one"), attachmentRefs: ["shared-file"] }],
    draft: { content: "draft", attachmentRefs: ["shared-file", "draft-file"] },
  });
  const next = await records.commit({
    id: first.id,
    expectedRevision: 2,
    draft: null,
  });
  expect(next.attachmentRefs).toEqual(["shared-file"]);
  expect(
    (await records.events(first.id, 2)).events[0]?.releasedAttachmentRefs,
  ).toEqual(["draft-file"]);
});

it("writes a tombstone before erasure and never resurrects deleted content or identities after restart", async () => {
  const root = await directory();
  const records = await store(root);
  const first = await records.create({ title: "secret title" });
  await records.commit({
    id: first.id,
    expectedRevision: 1,
    appendMessages: [message("one", "secret message")],
    draft: { content: "secret draft", attachmentRefs: ["released-file"] },
  });
  const originalLog = await readFile(join(root, `${first.id}.jsonl`), "utf8");
  const removed = await records.remove(first.id, 2);
  expect(await records.remove(first.id, 2)).toEqual(removed);
  expect(removed.deletedAt).toBeTruthy();
  expect(await records.get(first.id)).toBeNull();
  expect((await records.get(first.id, true))?.messages).toEqual([]);
  expect(
    (await records.events(first.id, 2)).events[0]?.releasedAttachmentRefs,
  ).toEqual(["released-file"]);
  const files = await readdir(root);
  expect(files).toEqual([`${first.id}.deleted.json`]);
  expect(await readFile(join(root, files[0]!), "utf8")).not.toMatch(
    /secret (title|message|draft)/,
  );
  await records.close();
  const reopened = await store(root);
  expect(await reopened.get(first.id)).toBeNull();
  await expect(
    reopened.commit({
      id: first.id,
      expectedRevision: 3,
      appendMessages: [message("late")],
    }),
  ).rejects.toMatchObject({ code: "DELETED" });
  await expect(reopened.create({ id: first.id })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect(await reopened.list()).toEqual([]);
  expect(await reopened.list({ includeDeleted: true })).toHaveLength(1);
  await reopened.close();
  await writeFile(join(root, `${first.id}.jsonl`), originalLog);
  const reconciled = await store(root);
  expect(await reconciled.get(first.id)).toBeNull();
  expect(await readdir(root)).toEqual([`${first.id}.deleted.json`]);
});

it("recovers only an unsealed final append and keeps the preceding Unicode commit intact", async () => {
  const root = await directory();
  const records = await store(root);
  const first = await records.create({ title: "中文🐈" });
  await records.commit({
    id: first.id,
    expectedRevision: 1,
    appendMessages: [message("kept", "保留正文🐈")],
  });
  await records.close();
  await appendFile(join(root, `${first.id}.jsonl`), '{"partial":');
  const recovered = await store(root);
  expect((await recovered.get(first.id))?.messages[0]?.content).toBe(
    "保留正文🐈",
  );
  expect((await recovered.get(first.id))?.revision).toBe(2);
  const log = await readFile(join(root, `${first.id}.jsonl`), "utf8");
  expect(log.endsWith("\n")).toBe(true);
  expect(log).not.toContain("partial");
  await recovered.commit({
    id: first.id,
    expectedRevision: 2,
    patch: { title: "Recovered" },
  });
  expect((await recovered.get(first.id))?.revision).toBe(3);
});

it("refuses corruption inside a sealed frame rather than skipping persisted history", async () => {
  const root = await directory();
  const records = await store(root);
  const first = await records.create({});
  await records.close();
  await appendFile(join(root, `${first.id}.jsonl`), "{}\n");
  const invalid = new ConversationRecordStore(root);
  stores.push(invalid);
  await expect(invalid.initialize()).rejects.toThrow();
});

it("round-trips sizeable message and producer payloads without imposing an unrelated content limit", async () => {
  const root = await directory();
  const records = await store(root);
  const first = await records.create({});
  const content = "记录🐈".repeat(40_000);
  await records.commit({
    id: first.id,
    expectedRevision: 1,
    appendMessages: [message("long", content)],
    events: [{ type: "producer/output", payload: { content } }],
  });
  await records.close();
  const reopened = await store(root);
  expect((await reopened.get(first.id))?.messages[0]?.content).toBe(content);
  expect(
    (await reopened.events(first.id, 1)).events[0]?.events[0]?.payload,
  ).toEqual({ content });
});

it("drains already accepted writes before closing and rejects further work", async () => {
  const records = await store();
  const first = await records.create({});
  const pending = records.commit({
    id: first.id,
    expectedRevision: 1,
    appendMessages: [message("one")],
  });
  const closing = records.close();
  await expect(pending).resolves.toMatchObject({ revision: 2 });
  await closing;
  expect(records.close()).toBe(closing);
  expect(() => records.get(first.id)).toThrow();
});

it("constructs storage during real plugin activation and accepts bounded final commits without project or execution providers", async () => {
  const root = await directory();
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, owner),
  );
  let context!: PluginContext;
  let created!: ConversationRecordSnapshot;
  runtime.add({
    manifest: parsePluginManifest({
      ...manifest,
      id: CONVERSATION_RECORDS_OWNER,
      name: "Records",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
    }),
    load: async () => ({ activate }),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.records-consumer",
      name: "Records consumer",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [
        `${CONVERSATION_RECORDS_OWNER}.read`,
        `${CONVERSATION_RECORDS_OWNER}.write`,
      ],
      declarations: {},
      consumes: {
        query: { ...CONVERSATION_RECORDS_QUERY, autoBind: true },
        write: { ...CONVERSATION_RECORDS_WRITE, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (activation) => {
        context = activation;
        context.lifetime.finalize(async (lease) => {
          lease.assertActive();
          await context.services!.write!.call("commit", {
            id: created.id,
            expectedRevision: created.revision,
            appendMessages: [
              {
                ...message("terminal"),
                role: "assistant",
                content: "final answer",
              },
            ],
            events: [{ type: "run/completed", payload: { result: "saved" } }],
          });
        });
      },
    }),
  });
  try {
    await runtime.reconcile(
      new Set([CONVERSATION_RECORDS_OWNER, "example.records-consumer"]),
    );
    expect(runtime.list().every((entry) => entry.state === "active")).toBe(
      true,
    );
    const changes = context.services!.query!.subscribe("changed");
    const next = changes.next();
    created = (await context.services!.write!.call(
      "create",
      {},
    )) as ConversationRecordSnapshot;
    expect((await next).value).toMatchObject({
      id: created.id,
      cursor: 1,
      kind: "created",
    });
    await changes.return?.();
    await runtime.close();
    expect(runtime.list().every((entry) => entry.state === "inactive")).toBe(
      true,
    );
    await expect(
      context.services!.query!.call("get", { id: created.id }),
    ).rejects.toThrow();
    const reopened = await store(
      join(root, CONVERSATION_RECORDS_OWNER, "records"),
    );
    const result = await reopened.get(created.id);
    expect(result?.messages[0]?.content).toBe("final answer");
    expect(result).not.toHaveProperty("run");
    expect(result).not.toHaveProperty("projectId");
  } finally {
    await runtime.close();
  }
});
