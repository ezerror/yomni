import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunId, SessionId } from "@yomni/contracts";
import {
  CONVERSATION_RECORDS_OWNER,
  CONVERSATION_RECORDS_QUERY,
  CONVERSATION_RECORDS_WRITE,
} from "@yomni/contracts/conversation-records";
import {
  RUN_JOURNAL_QUERY,
  RUN_JOURNAL_WRITE,
  RUN_STATE_OWNER,
  RUN_STATE_QUERY,
  RUN_STATE_WRITE,
  RUN_TOOL_WAIT,
  type PrepareRunCommit,
  type RunSessionData,
  type ToolWaitIntent,
} from "@yomni/contracts/run-state";
import { parsePluginManifest, PluginRuntime } from "@yomni/plugin-host";
import {
  conversationRecordsClient,
  recordHistoryBase,
  type ConversationRecordsClient,
} from "@yomni/plugin-sdk/conversation-records";
import {
  commitRunResult,
  runStateClient,
  runCommitCoordinator,
  RunToolWaitClient,
  settleRunCommit,
  type RunStateClient,
} from "@yomni/plugin-sdk/run-state";
import { SessionEventJournal } from "../../../packages/agent-host/src/session-event-journal";
import { activate as recordsActivate } from "../../conversations/src/index";
import recordsManifest from "../../conversations/yomni-manifest.json";
import { activate as runActivate } from "../src/index";
import runManifest from "../yomni-manifest.json";

const roots: string[] = [];
const runtimes: PluginRuntime[] = [];
const consumer = "example.run-coordinator";
interface Clients {
  records: ConversationRecordsClient;
  runs: RunStateClient;
  waits: RunToolWaitClient;
}
async function directory() {
  const root = await mkdtemp(join(tmpdir(), "yomni-run-protocol-"));
  roots.push(root);
  return root;
}
async function harness(
  root: string,
  finalize?: (clients: Clients) => Promise<void>,
) {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, owner),
  );
  runtimes.push(runtime);
  let clients!: Clients;
  for (const source of [
    {
      id: CONVERSATION_RECORDS_OWNER,
      manifest: recordsManifest,
      activate: recordsActivate,
    },
    { id: RUN_STATE_OWNER, manifest: runManifest, activate: runActivate },
  ])
    runtime.add({
      manifest: parsePluginManifest({
        ...source.manifest,
        id: source.id,
        name: source.id,
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
      }),
      load: async () => ({ activate: source.activate }),
    });
  runtime.add({
    manifest: parsePluginManifest({
      id: consumer,
      name: "Run coordinator",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [
        `${CONVERSATION_RECORDS_OWNER}.read`,
        `${CONVERSATION_RECORDS_OWNER}.write`,
        `${RUN_STATE_OWNER}.read`,
        `${RUN_STATE_OWNER}.write`,
        `${RUN_STATE_OWNER}.tool-wait`,
      ],
      declarations: {},
      consumes: {
        recordsQuery: { ...CONVERSATION_RECORDS_QUERY, autoBind: true },
        recordsWrite: { ...CONVERSATION_RECORDS_WRITE, autoBind: true },
        runQuery: { ...RUN_STATE_QUERY, autoBind: true },
        runWrite: { ...RUN_STATE_WRITE, autoBind: true },
        wait: { ...RUN_TOOL_WAIT, autoBind: true },
        journalQuery: { ...RUN_JOURNAL_QUERY, autoBind: true },
        journalWrite: { ...RUN_JOURNAL_WRITE, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        const handles = host.services!;
        clients = {
          waits: new RunToolWaitClient(handles.wait!),
          records: conversationRecordsClient({
            query: handles.recordsQuery!,
            write: handles.recordsWrite!,
          }),
          runs: runStateClient({
            query: handles.runQuery!,
            write: handles.runWrite!,
            journalQuery: handles.journalQuery!,
            journalWrite: handles.journalWrite!,
          }),
        };
        if (finalize) host.lifetime.finalize(() => finalize(clients));
      },
    }),
  });
  await runtime.reconcile(
    new Set([CONVERSATION_RECORDS_OWNER, RUN_STATE_OWNER, consumer]),
  );
  expect(runtime.list().every((plugin) => plugin.state === "active")).toBe(
    true,
  );
  return { ...clients, runtime };
}
function data(
  runId = randomUUID() as RunId,
  status: NonNullable<RunSessionData["run"]>["status"] = "running",
): RunSessionData {
  return {
    run: {
      version: 1,
      runId,
      status,
      phase: "model",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    pendingInputs: [],
    pendingObservations: [],
  };
}

it("persists a sole pre-effect wait across restart and grants only one scoped decision", async () => {
  const root = await directory();
  const initial = await harness(root);
  const sessionId = randomUUID();
  const run = data().run!;
  const projectId = "project";
  const scope = { sessionId, projectId };
  const intent: ToolWaitIntent = {
    sessionId,
    runId: run.runId,
    callId: "create",
    kind: "approval",
    tool: "filesystem_create",
    toolOwner: "example.filesystem",
    fingerprint: "a".repeat(64),
    workspacePath: "D:/workspace",
  };
  const assistant = {
    id: "tool-round",
    role: "assistant" as const,
    content: "",
    createdAt: new Date().toISOString(),
    toolCalls: [
      { id: intent.callId, name: intent.tool, input: { path: "test.txt" } },
    ],
  };
  const input: RunSessionData = {
    ...data(run.runId),
    run: {
      ...run,
      phase: "tool",
      recoverableInvocation: {
        projectId,
        workspacePath: intent.workspacePath!,
        selection: {
          profileId: "profile",
          model: "model",
          reasoningEffort: "none",
        },
      },
    },
    toolExecution: {
      version: 1,
      runId: run.runId,
      assistant: {
        ...assistant,
        toolCalls: [
          ...assistant.toolCalls,
          { id: "other", name: "read", input: {} },
        ],
      },
      dispatched: [intent.callId, "other"],
      results: [],
    },
  };
  const concurrent = await initial.runs.commit({
    sessionId,
    expectedRevision: 0,
    data: input,
  });
  await expect(initial.waits.park(intent, scope)).resolves.toBeNull();
  await initial.runs.commit({
    sessionId,
    expectedRevision: concurrent.revision,
    data: {
      ...input,
      toolExecution: {
        ...input.toolExecution!,
        assistant,
        dispatched: [intent.callId],
      },
    },
  });
  await expect(
    initial.waits.park(intent, { ...scope, projectId: "wrong" }),
  ).resolves.toBeNull();
  await expect(initial.waits.park(intent, scope)).resolves.toMatchObject({
    source: consumer,
  });
  await initial.runtime.close();

  const reopened = await harness(root);
  await expect(
    reopened.waits.park({ ...intent, fingerprint: "b".repeat(64) }, scope),
  ).rejects.toThrow("no longer matches");
  await expect(
    reopened.waits.decide(
      intent,
      { type: "allow" },
      { ...scope, projectId: "wrong" },
    ),
  ).resolves.toBe(false);
  const decisions = await Promise.all([
    reopened.waits.decide(intent, { type: "allow" }, scope),
    reopened.waits.decide(intent, { type: "deny" }, scope),
  ]);
  expect(decisions).toEqual([true, false]);
  expect((await reopened.runs.get(sessionId))?.data.toolWait?.decision).toEqual(
    { type: "allow" },
  );
  await expect(reopened.waits.park(intent, scope)).rejects.toThrow(
    "no longer matches",
  );
});
function result(
  sessionId: string,
  recordRevision: number,
  runRevision: number,
  current: RunSessionData,
): PrepareRunCommit {
  const operationId = randomUUID();
  return {
    sessionId,
    expectedRevision: runRevision,
    operationId,
    recordBase: {
      messageCount: 0,
      hash: "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
    },
    recordCommit: {
      id: sessionId,
      expectedRevision: recordRevision,
      operationId,
      appendMessages: [
        {
          id: "terminal-result",
          role: "assistant",
          content: "Final answer",
          createdAt: new Date().toISOString(),
        },
      ],
      events: [
        { type: "run/completed", payload: { runId: current.run!.runId } },
      ],
    },
    next: { ...current, run: { ...current.run!, status: "completed" } },
  };
}

afterEach(async () => {
  await Promise.allSettled(
    runtimes.splice(0).map((runtime) => runtime.close()),
  );
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

it("recovers process loss after records persisted the result but before run acknowledgement, even after a later record edit", async () => {
  const root = await directory();
  const first = await harness(root);
  const record = await first.records.create({ title: "Standalone" });
  const current = data();
  await first.runs.commit({
    sessionId: record.id,
    expectedRevision: 0,
    data: current,
  });
  const intent = await first.runs.prepare(
    result(record.id, record.revision, 1, current),
  );
  const content = await first.records.commit(intent.recordCommit);
  expect(content.operation).toMatchObject({
    operationId: intent.operationId,
    revision: 2,
  });
  expect((await first.runs.get(record.id))?.data.run?.status).toBe("running");
  await first.records.commit({
    id: record.id,
    expectedRevision: 2,
    patch: { title: "Edited while acknowledgement was lost" },
  });
  await first.runtime.close();

  const restarted = await harness(root);
  const [pending] = await restarted.runs.pending();
  expect(pending).toEqual(intent);
  const settled = await settleRunCommit(
    pending!,
    restarted.records,
    restarted.runs,
  );
  expect(settled).toMatchObject({
    recordRevision: 2,
    data: { run: { status: "completed" } },
  });
  expect(await restarted.runs.pending()).toEqual([]);
  const recovered = await restarted.records.get({ id: record.id });
  expect(recovered).toMatchObject({
    revision: 3,
    title: "Edited while acknowledgement was lost",
  });
  expect(recovered?.messages.map((message) => message.id)).toEqual([
    "terminal-result",
  ]);
  expect(recovered).not.toHaveProperty("run");
  expect(recovered).not.toHaveProperty("projectId");
  const events = await restarted.records.events({ id: record.id });
  expect(
    events.events
      .flatMap((change) => change.events)
      .filter((event) => event.type === "run/completed"),
  ).toHaveLength(1);
});

it("uses both real owners during bounded shutdown and publishes run completion only after its record commit", async () => {
  const root = await directory();
  let prepared!: PrepareRunCommit;
  const client = await harness(root, async ({ records, runs }) => {
    await commitRunResult(prepared, records, runs);
  });
  const record = await client.records.create();
  const current = data();
  await client.runs.commit({
    sessionId: record.id,
    expectedRevision: 0,
    data: current,
  });
  prepared = result(record.id, 1, 1, current);
  const changed = client.runs.changes();
  const preparing = changed.next();
  const closing = client.runtime.close();
  expect((await preparing).value).toMatchObject({ kind: "prepared" });
  expect((await changed.next()).value).toMatchObject({ kind: "acknowledged" });
  await closing;
  await expect(client.runs.get(record.id)).rejects.toThrow();

  const reopened = await harness(root);
  expect((await reopened.runs.get(record.id))?.data.run?.status).toBe(
    "completed",
  );
  expect(
    (await reopened.records.get({ id: record.id }))?.messages[0]?.content,
  ).toBe("Final answer");
});

it("rebases only appended output while preserving concurrent user metadata and draft changes", async () => {
  const client = await harness(await directory());
  const record = await client.records.create();
  const current = data();
  await client.runs.commit({
    sessionId: record.id,
    expectedRevision: 0,
    data: current,
  });
  const prepared = result(record.id, 1, 1, current);
  await client.records.commit({
    id: record.id,
    expectedRevision: 1,
    patch: {
      title: "Concurrent edit",
      pinned: true,
      preferences: { goalObjective: "User's new objective" },
    },
    draft: { content: "New user draft", attachmentRefs: ["new-draft-file"] },
  });
  await expect(
    commitRunResult(prepared, client.records, client.runs),
  ).resolves.toMatchObject({ data: { run: { status: "completed" } } });
  expect(await client.runs.pending()).toEqual([]);
  expect(await client.records.get({ id: record.id })).toMatchObject({
    title: "Concurrent edit",
    pinned: true,
    preferences: { goalObjective: "User's new objective" },
    draft: { content: "New user draft" },
    attachmentRefs: ["new-draft-file"],
    messages: [{ id: "terminal-result" }],
  });
});

it("adapts the existing native SessionEventJournal through granted public service handles", async () => {
  expect(
    runManifest.declarations.provides.access.find(
      (entry) => entry.id === "yomni.run-state.journal-write.append-batch",
    ),
  ).toMatchObject({
    effect: "write",
    scope: "global",
    title: expect.any(String),
    description: expect.any(String),
    locales: {
      zh: { title: expect.any(String), description: expect.any(String) },
    },
    target: {
      kind: "service-method",
      contract: RUN_JOURNAL_WRITE.contract,
      operation: "appendBatch",
    },
  });
  const root = await directory();
  const client = await harness(root);
  const id = randomUUID() as SessionId;
  const runId = randomUUID() as RunId;
  const events = new SessionEventJournal(client.runs.journal);
  await events.append({
    sessionId: id,
    runId,
    source: "model",
    type: "response",
    payload: { content: "内容", omitted: undefined },
  });
  await events.appendBatch(
    ["{", '"path":"fixture"}'].map((payload) => ({
      sessionId: id,
      runId,
      source: "model" as const,
      type: "tool.input.delta",
      payload,
    })),
  );
  expect(await events.read(id)).toMatchObject([
    { seq: 1, payload: { content: "内容" } },
    { seq: 2, payload: "{" },
    { seq: 3, payload: '"path":"fixture"}' },
  ]);
  expect(await client.records.get({ id })).toBeNull();
  await client.runtime.close();
  const restarted = await harness(root);
  expect(
    await new SessionEventJournal(restarted.runs.journal).read(id),
  ).toMatchObject([
    { seq: 1, runId },
    { seq: 2, runId },
    { seq: 3, runId },
  ]);
});

async function anchored(client: Clients) {
  const created = await client.records.create();
  const record = await client.records.commit({
    id: created.id,
    expectedRevision: created.revision,
    appendMessages: [
      {
        id: "run-input",
        role: "user",
        content: "Original question",
        createdAt: new Date().toISOString(),
      },
    ],
  });
  const current = data();
  const inputHistory = await recordHistoryBase(record.messages);
  const state: RunSessionData = {
    ...current,
    inputHistory,
    run: { ...current.run!, startMessageId: "run-input" },
  };
  await client.runs.commit({
    sessionId: record.id,
    expectedRevision: 0,
    data: state,
  });
  return {
    record,
    state,
    input: {
      ...result(record.id, record.revision, 1, state),
      recordBase: inputHistory,
    },
  };
}

it("recovers an actual concurrent CAS race, preserving a later appended user message, and settles duplicate workers once", async () => {
  const client = await harness(await directory());
  const { record, input } = await anchored(client);
  let raced = false;
  const racing: ConversationRecordsClient = {
    ...client.records,
    commit: async (request, scope) => {
      if (!raced) {
        raced = true;
        await client.records.commit({
          id: record.id,
          expectedRevision: request.expectedRevision,
          appendMessages: [
            {
              id: "new-user-input",
              role: "user",
              content: "Later question",
              createdAt: new Date().toISOString(),
            },
          ],
          patch: { title: "Latest title" },
        });
      }
      return client.records.commit(request, scope);
    },
  };
  const intent = await client.runs.prepare(input);
  await Promise.all([
    runCommitCoordinator(racing, client.runs).settle(intent),
    runCommitCoordinator(client.records, client.runs).settle(intent),
  ]);
  expect(
    (await client.records.get({ id: record.id }))?.messages.map(
      (message) => message.id,
    ),
  ).toEqual(["run-input", "new-user-input", "terminal-result"]);
  expect((await client.records.get({ id: record.id }))?.title).toBe(
    "Latest title",
  );
  expect(
    (await client.records.events({ id: record.id })).events
      .flatMap((change) => change.events)
      .filter((event) => event.type === "run/completed"),
  ).toHaveLength(1);
});

it("rejects a removed input before preparation and a history reset after preparation", async () => {
  const client = await harness(await directory());
  const first = await anchored(client);
  await client.records.commit({
    id: first.record.id,
    expectedRevision: first.record.revision,
    messages: [],
  });
  await expect(
    runCommitCoordinator(client.records, client.runs).commit(first.input),
  ).rejects.toMatchObject({ code: "HISTORY" });
  expect(await client.runs.pending()).toEqual([]);

  const second = await anchored(client);
  const intent = await client.runs.prepare(second.input);
  await client.records.commit({
    id: second.record.id,
    expectedRevision: second.record.revision,
    messages: [],
  });
  await expect(
    runCommitCoordinator(client.records, client.runs).settle(intent),
  ).rejects.toMatchObject({ code: "HISTORY" });
  expect(
    (await client.records.get({ id: second.record.id }))?.messages,
  ).toEqual([]);
  expect((await client.runs.get(second.record.id))?.data.run?.status).toBe(
    "running",
  );
});

it("acks an existing receipt after later message removal without replaying removed output", async () => {
  const root = await directory();
  const client = await harness(root);
  const { record, input } = await anchored(client);
  const intent = await client.runs.prepare(input);
  const saved = await client.records.commit(intent.recordCommit);
  await client.records.commit({
    id: record.id,
    expectedRevision: saved.revision,
    messages: [],
    patch: { title: "Reset history" },
  });
  await client.runtime.close();
  const restarted = await harness(root);
  await expect(
    runCommitCoordinator(restarted.records, restarted.runs).recover(),
  ).resolves.toMatchObject([{ data: { run: { status: "completed" } } }]);
  expect(await restarted.records.get({ id: record.id })).toMatchObject({
    title: "Reset history",
    messages: [],
  });
});

it("keeps an uncertain successful record commit recoverable without duplicating output", async () => {
  const client = await harness(await directory());
  const { record, input } = await anchored(client);
  const uncertain: ConversationRecordsClient = {
    ...client.records,
    commit: async (request, scope) => {
      await client.records.commit(request, scope);
      throw new Error("Response lost after durable commit");
    },
  };
  await expect(
    runCommitCoordinator(uncertain, client.runs).commit(input),
  ).resolves.toMatchObject({ data: { run: { status: "completed" } } });
  expect(
    (await client.records.get({ id: record.id }))?.messages.filter(
      (message) => message.id === "terminal-result",
    ),
  ).toHaveLength(1);
});

it("rejects cancelled and replaced runs, and cannot resurrect a record deleted after preparation", async () => {
  const client = await harness(await directory());
  const first = await anchored(client);
  await client.runs.commit({
    sessionId: first.record.id,
    expectedRevision: 1,
    data: { ...first.state, run: { ...first.state.run!, status: "cancelled" } },
  });
  await expect(
    runCommitCoordinator(client.records, client.runs).commit({
      ...first.input,
      expectedRevision: 2,
    }),
  ).rejects.toThrow();
  await expect(
    client.runs.commit({
      sessionId: first.record.id,
      expectedRevision: 2,
      data: first.state,
    }),
  ).rejects.toThrow();
  await client.runs.commit({
    sessionId: first.record.id,
    expectedRevision: 2,
    data: data(),
  });
  await expect(
    runCommitCoordinator(client.records, client.runs).commit({
      ...first.input,
      expectedRevision: 3,
    }),
  ).rejects.toThrow();
  expect(
    (await client.records.get({ id: first.record.id }))?.messages.map(
      (message) => message.id,
    ),
  ).toEqual(["run-input"]);

  const second = await anchored(client);
  const intent = await client.runs.prepare(second.input);
  await client.records.remove({
    id: second.record.id,
    expectedRevision: second.record.revision,
  });
  await expect(
    runCommitCoordinator(client.records, client.runs).settle(intent),
  ).rejects.toMatchObject({ code: "DELETED" });
  await client.runs.erase(second.record.id);
  await expect(
    runCommitCoordinator(client.records, client.runs).settle(intent),
  ).rejects.toMatchObject({ code: "STALE" });
  expect(await client.records.get({ id: second.record.id })).toBeNull();
  expect(await client.runs.get(second.record.id)).toBeNull();
});

it("stops aborted coordination before content admission and preserves its durable intent for explicit recovery", async () => {
  const client = await harness(await directory());
  const { record, input } = await anchored(client);
  const intent = await client.runs.prepare(input);
  const controller = new AbortController();
  const aborting: ConversationRecordsClient = {
    ...client.records,
    operation: async (...args) => {
      const receipt = await client.records.operation(...args);
      controller.abort();
      return receipt;
    },
  };
  await expect(
    runCommitCoordinator(aborting, client.runs).settle(intent, {
      signal: controller.signal,
    }),
  ).rejects.toThrow();
  expect(
    (await client.records.get({ id: record.id }))?.messages.map(
      (message) => message.id,
    ),
  ).toEqual(["run-input"]);
  expect((await client.runs.pending())[0]?.operationId).toBe(
    intent.operationId,
  );
});

it("bounds contention retries and resumes the persisted intent after editing stops", async () => {
  const client = await harness(await directory());
  const { record, input } = await anchored(client);
  let edits = 0;
  const editing: ConversationRecordsClient = {
    ...client.records,
    commit: async (request, scope) => {
      await client.records.commit({
        id: record.id,
        expectedRevision: request.expectedRevision,
        patch: { title: `Edit ${++edits}` },
      });
      return client.records.commit(request, scope);
    },
  };
  await expect(
    runCommitCoordinator(editing, client.runs, { maxRebases: 1 }).commit(input),
  ).rejects.toMatchObject({ code: "CONTENDED" });
  expect(edits).toBe(2);
  expect((await client.runs.get(record.id))?.data.run?.status).toBe("running");
  await expect(
    runCommitCoordinator(client.records, client.runs).recover(),
  ).resolves.toMatchObject([{ data: { run: { status: "completed" } } }]);
  expect((await client.records.get({ id: record.id }))?.title).toBe("Edit 2");
});
