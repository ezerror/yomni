import { afterEach, expect, it, vi } from "vitest";
import * as executionJson from "../../run-state/src/atomic-json";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, RunId, RunLifecycle } from "@yomni/contracts";
import { parsePluginManifest, PluginRuntime } from "@yomni/plugin-host";
import {
  CONVERSATION_WORKFLOW_QUERY,
  CONVERSATION_WORKFLOW_WRITE,
  CONVERSATION_WORKFLOW_RUNS,
  CONVERSATION_WORKFLOW_QUEUE,
} from "@yomni/contracts/conversation-workflow";
import {
  CONVERSATION_RECORDS_QUERY,
  CONVERSATION_RECORDS_WRITE,
} from "@yomni/contracts/conversation-records";
import {
  RUN_STATE_QUERY,
  RUN_STATE_WRITE,
  RUN_JOURNAL_QUERY,
  RUN_JOURNAL_WRITE,
} from "@yomni/contracts/run-state";
import {
  conversationWorkflowClient,
  type ConversationWorkflowClient,
} from "@yomni/plugin-sdk/conversation-workflow";
import {
  conversationRecordsClient,
  type ConversationRecordsClient,
} from "@yomni/plugin-sdk/conversation-records";
import {
  runStateClient,
  type RunStateClient,
} from "@yomni/plugin-sdk/run-state";
import { activate as recordsActivate } from "../../conversations/src/index";
import recordsManifest from "../../conversations/yomni-manifest.json";
import { activate as runsActivate } from "../../run-state/src/index";
import runsManifest from "../../run-state/yomni-manifest.json";
import { activate } from "../src/index";
import manifest from "../yomni-manifest.json";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, appendFile: vi.fn(actual.appendFile) };
});

const roots: string[] = [];
const runtimes: PluginRuntime[] = [];
async function directory() {
  const root = await mkdtemp(join(tmpdir(), "yomni-conversation-workflow-"));
  roots.push(root);
  return root;
}
async function harness(
  root = "",
  finalize?: (workflow: ConversationWorkflowClient) => Promise<void>,
) {
  root ||= await directory();
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, owner),
  );
  runtimes.push(runtime);
  let workflow!: ConversationWorkflowClient,
    records!: ConversationRecordsClient,
    runs!: RunStateClient;
  for (const source of [
    {
      id: "yomni.conversations",
      manifest: recordsManifest,
      activate: recordsActivate,
    },
    { id: "yomni.run-state", manifest: runsManifest, activate: runsActivate },
    { id: "yomni.conversation-workflow", manifest, activate },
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
      id: "example.workflow-consumer",
      name: "Workflow consumer",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [
        "yomni.conversation-workflow.read",
        "yomni.conversation-workflow.write",
        "yomni.conversations.read",
        "yomni.conversations.write",
        "yomni.run-state.read",
        "yomni.run-state.write",
      ],
      declarations: {},
      consumes: {
        query: { ...CONVERSATION_WORKFLOW_QUERY, autoBind: true },
        write: { ...CONVERSATION_WORKFLOW_WRITE, autoBind: true },
        execution: { ...CONVERSATION_WORKFLOW_RUNS, autoBind: true },
        queue: { ...CONVERSATION_WORKFLOW_QUEUE, autoBind: true },
        recordsQuery: { ...CONVERSATION_RECORDS_QUERY, autoBind: true },
        recordsWrite: { ...CONVERSATION_RECORDS_WRITE, autoBind: true },
        runQuery: { ...RUN_STATE_QUERY, autoBind: true },
        runWrite: { ...RUN_STATE_WRITE, autoBind: true },
        journalQuery: { ...RUN_JOURNAL_QUERY, autoBind: true },
        journalWrite: { ...RUN_JOURNAL_WRITE, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        const handles = host.services!;
        workflow = conversationWorkflowClient({
          query: handles.query!,
          write: handles.write!,
          runs: handles.execution!,
          queue: handles.queue!,
        });
        if (finalize) host.lifetime.finalize(() => finalize(workflow));
        records = conversationRecordsClient({
          query: handles.recordsQuery!,
          write: handles.recordsWrite!,
        });
        runs = runStateClient({
          query: handles.runQuery!,
          write: handles.runWrite!,
          journalQuery: handles.journalQuery!,
          journalWrite: handles.journalWrite!,
        });
      },
    }),
  });
  await runtime.reconcile(
    new Set([
      "yomni.conversations",
      "yomni.run-state",
      "yomni.conversation-workflow",
      "example.workflow-consumer",
    ]),
  );
  expect(
    runtime.list().map((entry) => ({
      id: entry.manifest.id,
      state: entry.state,
      error: entry.error,
    })),
  ).toEqual(
    expect.arrayContaining([
      { id: "yomni.conversation-workflow", state: "active", error: undefined },
      { id: "example.workflow-consumer", state: "active", error: undefined },
    ]),
  );
  return { root, runtime, workflow, records, runs };
}
const message = (
  id: string,
  role: ChatMessage["role"] = "user",
  content = id,
): ChatMessage => ({ id, role, content, createdAt: new Date().toISOString() });
const run = (): RunLifecycle => ({
  version: 1,
  runId: randomUUID() as RunId,
  status: "running",
  phase: "model",
  startedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});
afterEach(async () => {
  await Promise.allSettled(
    runtimes.splice(0).map((runtime) => runtime.close()),
  );
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

it("constructs its real workflow owner during activation and persists standalone content only at the first durable message", async () => {
  const client = await harness();
  const draft = await client.workflow.create(undefined, { hidden: true });
  expect(draft.projectId).toBeUndefined();
  expect(await client.records.get({ id: draft.id })).toBeNull();
  expect(await client.runs.get(draft.id)).toBeNull();
  const created: string[] = [];
  const stop = client.workflow.onCreated((value) => created.push(value.id));
  await client.workflow.appendMessage(draft.id, message("first"));
  await client.workflow.setBookmark(draft.id, undefined, "first", true);
  await client.workflow.update(draft.id, { title: "Renamed", pinned: true });
  const current = await client.workflow.get(draft.id);
  expect(current).toMatchObject({
    hidden: true,
    title: "Renamed",
    pinned: true,
    bookmarkedMessageIds: ["first"],
    messages: [{ id: "first" }],
  });
  expect(current?.projectId).toBeUndefined();
  expect(created).toEqual([draft.id]);
  const record = await client.records.get({ id: draft.id });
  expect(record).not.toHaveProperty("run");
  expect(record).not.toHaveProperty("projectId");
  expect(await client.runs.get(draft.id)).toBeNull();
  const branch = await client.workflow.fork(draft.id, undefined, "first");
  expect(branch.messages).toHaveLength(1);
  expect(branch.messages[0]?.id).not.toBe("first");
  stop();
});

it("starts a project-free run, owns queue closure in run-state and commits terminal messages through the coordinator", async () => {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  const executing = run();
  await client.workflow.beginRun(
    draft.id,
    undefined,
    { ...message("input"), executionMode: "goal" },
    executing,
  );
  await client.workflow.queueInput(draft.id, undefined, message("queued"));
  const queued = await client.workflow.readPendingInputs(draft.id);
  expect(queued.messages.map((item) => item.id)).toEqual(["queued"]);
  await expect(
    client.workflow.changeQueuedInput(draft.id, undefined, "queued", {
      remove: true,
    }),
  ).rejects.toThrow();
  await client.workflow.releaseQueuedInput(draft.id, "queued");
  await client.workflow.changeQueuedInput(draft.id, undefined, "queued", {
    content: "Updated queued question",
  });
  await client.workflow.finishRun(
    draft.id,
    undefined,
    executing.runId,
    "completed",
    message("answer", "assistant", "Result"),
  );
  const current = await client.workflow.get(draft.id);
  expect(current).toMatchObject({
    run: { status: "completed" },
    messages: [{ id: "input" }, { id: "answer" }],
    goal: { status: "active" },
    pendingInputs: [{ content: "Updated queued question" }],
  });
  expect(await client.records.get({ id: draft.id })).not.toHaveProperty("run");
  expect((await client.runs.get(draft.id))?.data.goal?.iterations).toBe(0);
  await client.workflow.settleGoal(draft.id, undefined, executing.runId, true);
  expect((await client.runs.get(draft.id))?.data.goal?.status).toBe("complete");
  await expect(
    client.workflow.updateRunDraft(draft.id, executing.runId, {
      content: "Late output",
    }),
  ).rejects.toThrow();
});

it("keeps tool checkpoints in run-state and commits a complete tool turn exactly once", async () => {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  const executing = run();
  await client.workflow.beginRun(
    draft.id,
    undefined,
    message("input"),
    executing,
  );
  const assistant: ChatMessage = {
    toolCalls: [
      { id: "opaque-call", name: "example_tool", input: { value: 1 } },
    ],
    ...message("tool-round", "assistant", ""),
  };
  const result: ChatMessage = {
    toolCallId: "opaque-call",
    ...message("tool-result", "tool", "Saved result"),
  };
  await client.workflow.saveToolExecution(draft.id, executing.runId, {
    type: "prepared",
    assistant,
  });
  expect(
    (await client.records.get({ id: draft.id }))?.messages.map(
      (item) => item.id,
    ),
  ).toEqual(["input"]);
  expect(
    (await client.runs.get(draft.id))?.data.toolExecution?.assistant.id,
  ).toBe("tool-round");
  await client.workflow.saveToolExecution(draft.id, executing.runId, {
    type: "dispatched",
    callId: "opaque-call",
  });
  await client.workflow.saveToolExecution(draft.id, executing.runId, {
    type: "result",
    message: result,
  });
  const { content: _content, ...changed } = result;
  await expect(
    client.workflow.appendToolTurn(draft.id, [
      assistant,
      { ...changed, content: "Tampered result" },
    ]),
  ).rejects.toThrow(/Incomplete/);
  await client.workflow.appendToolTurn(draft.id, [assistant, result]);
  await client.workflow.appendToolTurn(draft.id, [assistant, result]);
  expect((await client.runs.get(draft.id))?.data.toolExecution).toBeUndefined();
  expect(
    (await client.records.get({ id: draft.id }))?.messages.map(
      (item) => item.id,
    ),
  ).toEqual(["input", "tool-round", "tool-result"]);
  await client.workflow.finishRun(
    draft.id,
    undefined,
    executing.runId,
    "completed",
    message("final", "assistant"),
  );
  expect(
    (await client.workflow.get(draft.id))?.messages[1]?.toolCalls?.[0]?.id,
  ).toBe("opaque-call");
});

it("uses a CAS token for setup progress so parallel updates cannot silently replace each other", async () => {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  const activity: NonNullable<ChatMessage["setupActivity"]> = {
    runId: randomUUID() as RunId,
    owner: "example.setup",
    title: "Preparing workspace",
    completedTitle: "Workspace ready",
    status: "running",
    steps: [],
  };
  await client.workflow.stageSetup(draft.id, undefined, {
    ...message("setup"),
    setupActivity: activity,
  });
  const current = await client.workflow.get(draft.id);
  const updates = await Promise.allSettled([
    client.workflow.updateSetupActivity(
      draft.id,
      undefined,
      "setup",
      { ...activity, steps: [{ label: "First update" }] },
      current!.recordRevision!,
    ),
    client.workflow.updateSetupActivity(
      draft.id,
      undefined,
      "setup",
      { ...activity, steps: [{ label: "Second update" }] },
      current!.recordRevision!,
    ),
  ]);
  expect(
    updates.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  expect(
    (await client.workflow.get(draft.id))?.messages[0]?.setupActivity?.steps,
  ).toHaveLength(1);
});

it("persists deletion acknowledgements separately and refuses late messages after owner restart", async () => {
  const first = await harness();
  const draft = await first.workflow.create(undefined);
  await first.workflow.appendMessage(draft.id, message("input"));
  await first.workflow.delete(draft.id, {
    owners: ["example.owner-a", "example.owner-b"],
    forgetDerivedData: true,
  });
  expect(await first.records.get({ id: draft.id })).toBeNull();
  expect(await first.runs.get(draft.id)).toBeNull();
  await first.workflow.acknowledgePluginCleanup(draft.id, "example.owner-a");
  await first.runtime.close();
  const restarted = await harness(first.root);
  expect(await restarted.workflow.get(draft.id)).toBeNull();
  expect(await restarted.workflow.pendingPluginCleanups()).toMatchObject([
    {
      sessionId: draft.id,
      owners: ["example.owner-b"],
      forgetDerivedData: true,
    },
  ]);
  await expect(
    restarted.workflow.appendMessage(draft.id, message("late-user")),
  ).rejects.toThrow();
  await restarted.workflow.appendMessage(
    draft.id,
    message("late-model", "assistant"),
  );
  expect(await restarted.records.get({ id: draft.id })).toBeNull();
});

it("tombstones a discarded unsaved draft without making it a durable conversation", async () => {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  await client.workflow.delete(draft.id);
  expect(await client.workflow.list(undefined)).toEqual([]);
  await expect(
    client.workflow.appendMessage(draft.id, message("late-input")),
  ).rejects.toThrow();
  expect(await client.records.get({ id: draft.id })).toBeNull();
  expect(
    await client.records.get({ id: draft.id, includeDeleted: true }),
  ).toHaveProperty("deletedAt");
});

it("archives a persisted streaming draft as interrupted on the next real owner activation", async () => {
  const first = await harness();
  const draft = await first.workflow.create(undefined);
  const executing = run();
  await first.workflow.beginRun(
    draft.id,
    undefined,
    message("input"),
    executing,
  );
  await first.workflow.updateRunDraft(draft.id, executing.runId, {
    content: "Partial answer",
  });
  await first.runtime.close();
  const restarted = await harness(first.root);
  const current = await restarted.workflow.get(draft.id);
  expect(current?.run?.status).toBe("interrupted");
  expect(
    current?.messages.some((item) => item.content === "Partial answer"),
  ).toBe(true);
  expect(await restarted.records.get({ id: draft.id })).not.toHaveProperty(
    "run",
  );
});

it("uses the history guard in the actual finish path and preserves later user preferences", async () => {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  const executing = run();
  await client.workflow.beginRun(
    draft.id,
    undefined,
    message("input"),
    executing,
  );
  let record = (await client.records.get({ id: draft.id }))!;
  await client.records.commit({
    id: draft.id,
    expectedRevision: record.revision,
    patch: {
      title: "User title",
      preferences: { goalObjective: "New preference" },
    },
    draft: { content: "Unsent next message", attachmentRefs: [] },
  });
  await client.workflow.finishRun(
    draft.id,
    undefined,
    executing.runId,
    "completed",
    message("answer", "assistant"),
  );
  expect(await client.records.get({ id: draft.id })).toMatchObject({
    title: "User title",
    preferences: { goalObjective: "New preference" },
    draft: { content: "Unsent next message" },
  });
  const second = await client.workflow.create(undefined);
  const secondRun = run();
  await client.workflow.beginRun(
    second.id,
    undefined,
    message("second-input"),
    secondRun,
  );
  record = (await client.records.get({ id: second.id }))!;
  await client.records.commit({
    id: second.id,
    expectedRevision: record.revision,
    messages: [],
  });
  await expect(
    client.workflow.finishRun(
      second.id,
      undefined,
      secondRun.runId,
      "completed",
      message("orphan", "assistant"),
    ),
  ).rejects.toThrow();
  expect((await client.records.get({ id: second.id }))?.messages).toEqual([]);
  expect((await client.runs.get(second.id))?.data.run?.status).toBe("running");
});

it("retains attachment refs and gives an actionable result when the optional content provider is absent", async () => {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  await expect(
    client.workflow.appendMessage(draft.id, {
      ...message("input"),
      attachments: [
        {
          id: "attachment-ref",
          name: "sample.txt",
          mimeType: "text/plain",
          size: 5,
        },
      ],
    }),
  ).rejects.toThrow(/Enable an attachment content provider/);
  expect(await client.records.get({ id: draft.id })).toBeNull();
  await client.records.create({
    id: draft.id,
    initial: {
      messages: [
        {
          ...message("input"),
          attachmentRefs: ["attachment-ref"],
          metadata: {
            native: {
              attachments: [
                {
                  id: "attachment-ref",
                  name: "sample.txt",
                  mimeType: "text/plain",
                  size: 5,
                },
              ],
            },
          },
        },
      ],
    },
  });
  expect((await client.records.get({ id: draft.id }))?.attachmentRefs).toEqual([
    "attachment-ref",
  ]);
  await expect(
    client.workflow.fork(draft.id, undefined, "input"),
  ).rejects.toThrow(/attachment content provider/);
  expect(await client.workflow.list(undefined)).toHaveLength(1);
});

it("propagates bounded finalization through workflow to both data owners during whole-graph close", async () => {
  let id!: Awaited<ReturnType<ConversationWorkflowClient["create"]>>["id"];
  const executing = run();
  const first = await harness("", async (workflow) => {
    await workflow.finishRun(
      id,
      undefined,
      executing.runId,
      "completed",
      message("terminal", "assistant", "Saved during close"),
    );
  });
  const draft = await first.workflow.create(undefined);
  id = draft.id;
  await first.workflow.beginRun(id, undefined, message("input"), executing);
  await first.runtime.close();
  const restarted = await harness(first.root);
  expect(await restarted.workflow.get(id)).toMatchObject({
    run: { status: "completed" },
    messages: [
      { id: "input" },
      { id: "terminal", content: "Saved during close" },
    ],
  });
  await expect(first.workflow.get(id)).rejects.toThrow();
});

it("composes a catalog larger than the standard concurrent service-call budget", async () => {
  const client = await harness();
  for (let index = 0; index < 36; index++)
    await client.records.create({ title: `Conversation ${index}` });
  expect(await client.workflow.list(undefined)).toHaveLength(36);
});

it("never promotes opaque record preferences into execution truth", async () => {
  const client = await harness();
  const record = await client.records.create();
  await client.records.commit({
    id: record.id,
    expectedRevision: record.revision,
    patch: {
      preferences: {
        references: {
          workflow: {
            run: { status: "running" },
            pendingInputs: [{ id: "forged" }],
            toolExecution: { version: 1 },
            goal: { status: "active" },
          },
        },
      },
    },
  });
  const composed = await client.workflow.get(
    record.id as import("@yomni/contracts").SessionId,
  );
  expect(composed).not.toHaveProperty("run");
  expect(composed).not.toHaveProperty("toolExecution");
  expect(composed).not.toHaveProperty("goal");
  expect(composed?.pendingInputs).toBeUndefined();
  expect(await client.runs.get(record.id)).toBeNull();
});

it("lists the global catalog without project owner dependencies while unbound list stays scoped", async () => {
  const client = await harness();
  const standalone = await client.records.create({ title: "Standalone" });
  const related = await client.records.create({
    title: "Related",
    projectId: "uninstalled-project",
  });
  const removed = await client.records.create();
  await client.records.remove({
    id: removed.id,
    expectedRevision: removed.revision,
  });
  expect(
    (await client.workflow.catalog()).map((item) => item.id).sort(),
  ).toEqual([standalone.id, related.id].sort());
  expect(
    (await client.workflow.list(undefined)).map((item) => item.id),
  ).toEqual([standalone.id]);
  expect(
    (await client.workflow.list("uninstalled-project")).map((item) => item.id),
  ).toEqual([related.id]);
  expect((await client.workflow.catalog())[0]).not.toHaveProperty("messages");
});

it("recovers checkpoint cleanup after record history deletion succeeded but the run-state write failed", async () => {
  const first = await harness();
  const draft = await first.workflow.create(undefined);
  const executing = run();
  await first.workflow.beginRun(
    draft.id,
    undefined,
    message("input"),
    executing,
  );
  await first.workflow.finishRun(
    draft.id,
    undefined,
    executing.runId,
    "completed",
    message("answer", "assistant"),
  );
  const preview = await first.workflow.previewMessageDeletion(
    draft.id,
    undefined,
    "input",
  );
  const failing = vi
    .spyOn(executionJson, "writeJson")
    .mockRejectedValueOnce(new Error("Disk write failed after record commit"));
  try {
    await expect(
      first.workflow.deleteMessageTurn(
        draft.id,
        undefined,
        "input",
        preview.revision,
      ),
    ).rejects.toThrow(/Disk write failed/);
  } finally {
    failing.mockRestore();
  }
  expect((await first.records.get({ id: draft.id }))?.messages).toEqual([]);
  await first.runtime.close();
  const restarted = await harness(first.root);
  expect((await restarted.workflow.get(draft.id))?.messages).toEqual([]);
  expect((await restarted.workflow.get(draft.id))?.run).toBeUndefined();
  expect((await restarted.runs.get(draft.id))?.data.run).toBeUndefined();
  const nextRun = run();
  await restarted.workflow.beginRun(
    draft.id,
    undefined,
    message("new-input"),
    nextRun,
  );
  expect(
    (await restarted.workflow.get(draft.id))?.messages.map((item) => item.id),
  ).toEqual(["new-input"]);
});

it("keeps a failed first message from becoming an empty durable workflow record", async () => {
  const first = await harness();
  const draft = await first.workflow.create(undefined);
  vi.mocked(appendFile).mockRejectedValueOnce(
    new Error("First durable append failed"),
  );
  await expect(
    first.workflow.appendMessage(draft.id, message("first")),
  ).rejects.toThrow("First durable append failed");
  await first.runtime.close();
  const reopened = await harness(first.root);
  expect(await reopened.workflow.catalog()).toEqual([]);
  expect(await reopened.records.get({ id: draft.id })).toBeNull();
  await reopened.workflow.appendMessage(draft.id, message("retry"));
  const record = await reopened.records.get({ id: draft.id });
  expect(record).toMatchObject({ cursor: 1, messages: [{ id: "retry" }] });
});

it("keeps partial and steer reads open, then seals the actual run without losing its queued next turn", async () => {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  const executing = run();
  await client.workflow.beginRun(
    draft.id,
    undefined,
    message("input"),
    executing,
  );
  expect(
    await client.workflow.readPendingInputs(draft.id, true, 1),
  ).toMatchObject({ messages: [], closed: false });
  expect(
    await client.workflow.readPendingInputs(draft.id, true, undefined, "steer"),
  ).toMatchObject({ messages: [], closed: false });
  expect(
    await client.workflow.readPendingInputs(draft.id, false),
  ).toMatchObject({ messages: [], closed: false });
  await client.workflow.queueInput(draft.id, undefined, message("next-turn"));
  await client.workflow.closeInput(draft.id, executing.runId);
  await client.workflow.closeInput(draft.id, executing.runId);
  expect((await client.runs.get(draft.id))?.data).toMatchObject({
    inputClosed: true,
    pendingInputs: [{ id: "next-turn" }],
  });
  await expect(
    client.workflow.queueInput(draft.id, undefined, message("late-input")),
  ).rejects.toThrow();
  await client.workflow.finishRun(
    draft.id,
    undefined,
    executing.runId,
    "completed",
    message("answer", "assistant"),
  );
  const next = run();
  await client.workflow.beginRun(
    draft.id,
    undefined,
    message("next-turn"),
    next,
    "next-turn",
  );
  await expect(
    client.workflow.closeInput(draft.id, executing.runId),
  ).rejects.toThrow(/another/);
  await client.workflow.queueInput(
    draft.id,
    undefined,
    message("new-run-input"),
  );
  expect((await client.runs.get(draft.id))?.data).toMatchObject({
    run: { runId: next.runId },
    pendingInputs: [{ id: "new-run-input" }],
  });
  expect((await client.runs.get(draft.id))?.data.inputClosed).not.toBe(true);
});

it("supports a query-only SDK client and rejects unavailable operation groups with an actionable result", async () => {
  const client = await harness();
  const record = await client.records.create({ title: "Read only" });
  const query = client.runtime.serviceHandle(
    "example.workflow-consumer",
    "query",
  )!;
  const reader = conversationWorkflowClient({ query });
  expect((await reader.catalog()).map((item) => item.id)).toEqual([record.id]);
  const id = record.id as import("@yomni/contracts").SessionId;
  await expect(reader.update(id, { title: "Denied" })).rejects.toThrow(
    /Enable.*permissions/,
  );
  await expect(reader.closeInput(id, run().runId)).rejects.toThrow(
    /Enable.*permissions/,
  );
  await expect(
    reader.queueInput(id, undefined, message("Denied")),
  ).rejects.toThrow(/Enable.*permissions/);
  expect((await client.records.get({ id: record.id }))?.title).toBe(
    "Read only",
  );
});
