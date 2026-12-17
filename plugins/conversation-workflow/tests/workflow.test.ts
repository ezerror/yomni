import { afterEach, expect, it, vi } from "vitest";
import * as executionJson from "../../run-state/src/atomic-json";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, appendFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, RunId, RunLifecycle, SessionId } from "@yomni/contracts";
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
  RUN_TOOL_WAIT,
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
  RunToolWaitClient,
  type RunStateClient,
} from "@yomni/plugin-sdk/run-state";
import { SessionEventJournal } from "@yomni/plugin-sdk/session-event-journal";
import { MODEL_CLI_CATALOG_CONTRACT } from "@yomni/contracts/model-cli";
import { activate as recordsActivate } from "../../conversations/src/index";
import { ConversationRecordStore } from "../../conversations/src/record-store";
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
  withQueuedAttachment = false,
  resolveLaunch?: (agentId: string) => unknown,
  canReplace?: (input: unknown, projectId?: string, sessionId?: string) => unknown,
) {
  root ||= await directory();
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, owner),
  );
  runtimes.push(runtime);
  const launchOwner = "example.agent-launch";
  if (resolveLaunch) {
    const service = `${launchOwner}.catalog`;
    const permission = {
      id: "yomni.model-cli.read",
      title: "Read launch settings",
      description: "Read settings from the test launch provider",
      scope: "global" as const,
    };
    runtime.add({
      manifest: parsePluginManifest({
        id: launchOwner,
        name: "Test launch provider",
        version: "1.0.0",
        apiVersion: 1,
        main: "embedded",
        permissions: [permission.id, "yomni.conversations.read"],
        contributions: ["permissions", "services"],
        declarations: { provides: { permissions: [permission] } },
        provides: { [service]: MODEL_CLI_CATALOG_CONTRACT },
      }),
      load: async () => ({
        activate: async () => ({
          permissions: [permission],
          services: {
            [service]: {
              ...MODEL_CLI_CATALOG_CONTRACT,
              methods: {
                canReplaceInput: {
                  requiredPermissions: [permission.id, "yomni.conversations.read"],
                  call: (input, context) => canReplace?.(input, context.projectId, context.sessionId),
                },
                resolveLaunch: {
                  requiredPermissions: [permission.id],
                  call: (input) => resolveLaunch((input as { agentId: string }).agentId),
                },
              },
            },
          },
        }),
      }),
    });
  }
  const attachmentOwner = "example.workflow-queued-attachment";
  const attachmentService = `${attachmentOwner}.catalog`;
  const contentService = `${attachmentOwner}.content`;
  const contentContract = { contract: "yomni.attachments.content", apiVersion: 1 };
  const removedAttachments: string[] = [];
  const attachmentContract = { contract: "yomni.attachments.catalog", apiVersion: 1 };
  if (withQueuedAttachment)
    runtime.add({
      manifest: parsePluginManifest({
        id: attachmentOwner, name: "Queued attachment fixture", version: "1.0.0",
        apiVersion: 1, main: "embedded", declarations: {}, contributions: ["services"],
        provides: { [attachmentService]: attachmentContract, [contentService]: contentContract },
      }),
      load: async () => ({
        activate: async () => ({
          services: {
            [attachmentService]: {
              ...attachmentContract,
              methods: { get: { async call(input) {
                return (input as { id: string }).id === "attachment" ? { id: "attachment" } : null;
              } } },
            },
            [contentService]: {
              ...contentContract,
              methods: { remove: { async call(input) {
                removedAttachments.push(...(input as { ids: string[] }).ids);
              } } },
            },
          },
        }),
      }),
    });
  let workflow!: ConversationWorkflowClient,
    records!: ConversationRecordsClient,
    runs!: RunStateClient,
    waits!: RunToolWaitClient;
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
        "yomni.run-state.tool-wait",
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
        wait: { ...RUN_TOOL_WAIT, autoBind: true },
        journalQuery: { ...RUN_JOURNAL_QUERY, autoBind: true },
        journalWrite: { ...RUN_JOURNAL_WRITE, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        const handles = host.services!;
        waits = new RunToolWaitClient(handles.wait!);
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
  const startup = new Set([
    "yomni.conversations",
    "yomni.run-state",
    "yomni.conversation-workflow",
    "example.workflow-consumer",
    ...(withQueuedAttachment ? [attachmentOwner] : []),
  ]);
  const enabled = new Set(startup);
  if (resolveLaunch) enabled.add(launchOwner);
  await runtime.reconcile(enabled, undefined, startup);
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
  if (withQueuedAttachment)
    expect(runtime.list().find(({ manifest }) => manifest.id === attachmentOwner)).toMatchObject({ state: "active" });
  return { root, runtime, workflow, records, runs, waits, removedAttachments };
}
const message = (
  id: string,
  role: ChatMessage["role"] = "user",
  content = id,
): ChatMessage => ({ id, role, content, createdAt: new Date().toISOString() });

it("captures the agent's chat approval mode and preserves it after reopening", async () => {
  const resolveLaunch = vi.fn((agentId: string) => ({
    agentId,
    surface: "chat",
    adapterId: "codex",
    approvalMode: "ask",
  }));
  const first = await harness("", undefined, false, resolveLaunch);
  const launchProvider = () =>
    first.runtime.list().find(({ manifest }) => manifest.id === "example.agent-launch");
  expect(launchProvider()?.state).toBe("inactive");
  expect(await first.workflow.list()).toEqual([]);
  expect(launchProvider()?.state).toBe("inactive");
  const draft = await first.workflow.create(undefined, { launchAgentId: "agent" });
  expect(launchProvider()?.state).toBe("active");
  expect(draft.launchApproval).toEqual({ adapterId: "codex", mode: "ask" });
  expect(await first.records.get({ id: draft.id })).toBeNull();
  await first.workflow.appendMessage(draft.id, message("first"));
  expect(resolveLaunch).toHaveBeenCalledExactlyOnceWith("agent");
  await first.runtime.close();

  const restarted = await harness(first.root);
  expect((await restarted.workflow.get(draft.id))?.launchApproval).toEqual({ adapterId: "codex", mode: "ask" });
  expect((await restarted.workflow.create(undefined)).launchApproval).toBeUndefined();
});
const run = (): RunLifecycle => ({
  version: 1,
  runId: randomUUID() as RunId,
  status: "running",
  phase: "model",
  startedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

it.each(["linked", "offline", "invalid", "missing"] as const)(
  "keeps the original turn and revision when a native edit check is %s",
  async (scenario) => {
    const check = vi.fn(() => {
      if (scenario === "offline") throw new Error("fixture unavailable");
      if (scenario === "invalid") return { allowed: true };
      return false;
    });
    const { workflow, records, root, runtime } = scenario === "missing"
      ? await harness()
      : await harness("", undefined, false, () => undefined, check);
    const { id } = await workflow.create("project");
    await workflow.appendMessage(id, message("earlier"));
    const original = run();
    await workflow.beginRun(id, "project", message("original-user"), original);
    await workflow.finishRun(id, "project", original.runId, "completed", message("saved-reply", "assistant"));
    const preview = await workflow.previewMessageDeletion(id, "project", "original-user");
    const before = await records.get({ id });
    const profileId = randomUUID();
    const outcome = await workflow.deleteMessageTurn(id, "project", "original-user", preview.revision, {
      content: "private proposal",
      attachmentIds: [],
      cliProfileId: profileId,
    });
    expect(outcome).toEqual({ blocked: scenario === "linked" ? "linked" : "unavailable" });
    if (scenario !== "missing")
      expect(check).toHaveBeenCalledExactlyOnceWith(
        { profileId, retainedMessageIds: ["earlier"] }, "project", id,
      );
    expect(await records.get({ id })).toEqual(before);
    await runtime.close();
    const reopened = await harness(root);
    expect(await reopened.records.get({ id })).toEqual(before);
    // A deliberate user deletion still has its original meaning.
    await reopened.workflow.deleteMessageTurn(id, "project", "original-user", preview.revision);
    expect((await reopened.workflow.get(id))?.messages.map(({ id }) => id)).toEqual(["earlier"]);
  },
);

it("checks the selected native profile after revision validation, then allows an editable turn", async () => {
  const check = vi.fn(() => true);
  const { workflow } = await harness("", undefined, false, () => undefined, check);
  const { id } = await workflow.create(undefined);
  await workflow.appendMessage(id, message("latest"));
  const { revision } = await workflow.previewMessageDeletion(id, undefined, "latest");
  const replacement = { content: "new", attachmentIds: [], cliProfileId: randomUUID() };
  await expect(workflow.deleteMessageTurn(id, undefined, "latest", "stale", replacement)).rejects.toThrow();
  expect(check).not.toHaveBeenCalled();
  await workflow.deleteMessageTurn(id, undefined, "latest", revision, replacement);
  expect(check).toHaveBeenCalledTimes(1);
  expect((await workflow.get(id))?.messages).toEqual([]);
});

it("notifies lists and preserves the preferred first-turn title across restart", async () => {
  const { workflow, root, runtime } = await harness();
  const { id } = await workflow.create(undefined);
  const first = message("first", "user", "帮我检查一下设置页面的黑暗模式");
  const execution = run();
  await workflow.beginRun(id, undefined, first, execution);
  expect(await workflow.get(id)).toMatchObject({ title: first.content, titleOrigin: "first-message" });
  const changed = vi.fn();
  const stop = workflow.onChanged(changed);
  expect(await workflow.applyRunTitle(id, "wrong", "Wrong chat", "generated")).toBe(false);
  expect(await workflow.applyRunTitle(id, first.id, "设置深色模式", "generated")).toBe(true);
  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(expect.objectContaining({ sessionId: id })));
  expect((await workflow.list()).find(item => item.id === id)?.title).toBe("设置深色模式");
  expect(await workflow.applyRunTitle(id, first.id, "设置页深色模式检查", "agent")).toBe(true);
  expect(await workflow.applyRunTitle(id, first.id, "Too late", "generated")).toBe(false);
  await workflow.finishRun(id, undefined, execution.runId, "completed");
  stop();
  await runtime.close();
  const reopened = (await harness(root)).workflow;
  expect(await reopened.get(id)).toMatchObject({
    title: "设置页深色模式检查", titleOrigin: "agent", messages: [expect.objectContaining({ id: first.id })],
  });
});

it("protects even a manual title identical to the seed from delayed automatic writes", async () => {
  const { workflow } = await harness();
  const { id } = await workflow.create(undefined);
  await workflow.beginRun(id, undefined, message("first"), run());
  await workflow.update(id, { title: "first" });
  expect(await workflow.applyRunTitle(id, "first", "Late", "generated")).toBe(false);
  expect(await workflow.applyRunTitle(id, "first", "Later", "agent")).toBe(false);
  expect(await workflow.get(id)).toMatchObject({ title: "first", titleOrigin: "manual" });
});

it("projects the most recent chat or terminal agent without replacing other preferences", async () => {
  const { records, workflow } = await harness();
  const modelSelection = { profileId: "native-codex", model: "gpt-6.2-sol", reasoningEffort: "default" };
  const created = await records.create({ title: "Same task", initial: { preferences: { modelSelection } } });
  const id = created.id as SessionId;
  const first = { ...run(), agentName: "Codex", startedAt: "2026-12-01T01:00:00.000Z" };
  await workflow.beginRun(id, undefined, message("start chat"), first);
  await workflow.finishRun(id, undefined, first.runId, "completed");
  expect(await workflow.getSummary(id)).toHaveProperty("agent.name", "Codex");
  expect(await workflow.get(id)).toHaveProperty("modelSelection", modelSelection);

  const stored = (await records.getSummary?.({ id }))!;
  await records.commit({
    id, expectedRevision: stored.revision,
    patch: { preferences: {
      ...stored.preferences,
      presentation: { ...stored.preferences.presentation, lastAgent: { name: "Pi", startedAt: "2026-12-01T02:00:00.000Z" } },
    } },
  });
  expect(await workflow.getSummary(id)).toHaveProperty("agent.name", "Pi");
  expect(await workflow.getForDisplay(id)).toHaveProperty("modelSelection", modelSelection);

  const resumed = { ...run(), agentName: "Yomni", startedAt: "2026-12-01T03:00:00.000Z" };
  await workflow.beginRun(id, undefined, message("resume in chat"), resumed);
  expect(await workflow.list()).toEqual([expect.objectContaining({
    id,
    agent: { name: "Yomni", startedAt: resumed.startedAt },
  })]);
});
afterEach(async () => {
  await Promise.allSettled(
    runtimes.splice(0).map((runtime) => runtime.close()),
  );
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

it("preserves an armed tool wait but interrupts an approval once its execution outcome may be unknown", async () => {
  const root = await directory();
  const initial = await harness(root);
  const draft = await initial.workflow.create(undefined);
  const execution = {
    ...run(),
    startMessageId: "start",
    recoverableInvocation: {
      selection: { profileId: "managed", model: "fixture", reasoningEffort: "none" as const },
      workspacePath: "D:/workspace",
    },
  };
  const call = { id: "create", name: "filesystem_create", input: { path: "fixture.txt" } };
  await initial.workflow.beginRun(draft.id, undefined, message("start"), execution);
  await initial.workflow.saveToolExecution(draft.id, execution.runId, {
    type: "prepared", assistant: { ...message("round", "assistant", ""), toolCalls: [call] },
  });
  await initial.workflow.saveToolExecution(draft.id, execution.runId, { type: "dispatched", callId: call.id });
  const wait = {
    kind: "approval" as const, sessionId: draft.id, runId: execution.runId,
    callId: call.id, tool: call.name, toolOwner: "example.filesystem",
    fingerprint: "a".repeat(64), workspacePath: "D:/workspace",
  };
  await expect(initial.waits.park(wait, { sessionId: draft.id })).resolves.toMatchObject(wait);
  await initial.runtime.close();

  const reopened = await harness(root);
  expect((await reopened.workflow.get(draft.id))?.run?.status).toBe("running");
  expect((await reopened.workflow.get(draft.id))?.messages.map((entry) => entry.id)).toEqual(["start"]);
  await expect(reopened.waits.decide(wait, { type: "allow" }, { sessionId: draft.id })).resolves.toBe(true);
  await reopened.runtime.close();

  const interrupted = await harness(root);
  expect((await interrupted.workflow.get(draft.id))?.run?.status).toBe("interrupted");
  expect((await interrupted.runs.get(draft.id))?.data.toolWait).toBeUndefined();
  await interrupted.workflow.recoverToolExecution(draft.id, undefined);
  const recovered = (await interrupted.workflow.get(draft.id))?.messages.at(-1);
  expect(recovered).toMatchObject({ role: "tool", toolCallId: call.id });
  expect(JSON.parse(recovered!.content)).toMatchObject({ error: { code: "EXECUTION_UNKNOWN" } });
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

it("keeps history but does not copy the old queue model into a regenerated turn", async () => {
  const { workflow } = await harness();
  const source = await workflow.create(undefined);
  const queued = {
    ...message("old-input"),
    queueTiming: "after-turn" as const,
    queueSelection: {
      profileId: "old-profile",
      model: "old-model",
      reasoningEffort: "none" as const,
    },
  };
  await workflow.appendMessage(source.id, message("first"));
  await workflow.appendMessage(source.id, queued);
  const regenerated = await workflow.fork(
    source.id,
    undefined,
    queued.id,
    "Regenerated input",
  );
  expect(regenerated.messages).toHaveLength(1);
  expect(regenerated.pendingInputs).toHaveLength(1);
  expect(regenerated.pendingInputs?.[0]).toMatchObject({ content: "Regenerated input" });
  expect(regenerated.pendingInputs?.[0]?.queueSelection).toBeUndefined();
  expect(regenerated.pendingInputs?.[0]?.queueTiming).toBeUndefined();
  expect((await workflow.get(source.id))?.messages.at(-1)).toMatchObject(queued);
});

it("keeps side chat turns separate, restores attached chats and discards temporary chats on activation", async () => {
  const root = await directory();
  const { workflow, runtime } = await harness(root);
  const parent = await workflow.create(undefined);
  await workflow.appendMessage(parent.id, { ...message("parent"), content: "Main task" });
  const parentRun = run();
  await workflow.beginRun(parent.id, undefined, message("running-parent"), parentRun);

  const attached = await workflow.openSideConversation(parent.id, undefined, { selectedText: "Main task" });
  const temporary = await workflow.openSideConversation(parent.id, undefined, { temporary: true });
  expect(attached.sideConversation).toMatchObject({ parentSessionId: parent.id, persistence: "attached", selectedText: "Main task" });
  expect(attached.messages).toEqual(expect.arrayContaining([expect.objectContaining({ content: "Main task" })]));
  expect(attached.messages.some((item) => item.id === "parent")).toBe(false);
  expect(await workflow.workspaceSession(attached.id, undefined)).toBe(parent.id);
  expect(await workflow.workspaceSession(attached.id, "other").catch(() => "mismatch")).toBe("mismatch");
  expect((await workflow.catalog()).map((item) => item.id)).toEqual([parent.id]);
  expect(await workflow.listSideConversations(parent.id, "other")).toEqual([]);
  await expect(workflow.openSideConversation(attached.id, undefined)).rejects.toThrow();

  const sideRun = run();
  await workflow.beginRun(attached.id, undefined, { ...message("side"), content: "Why this approach?" }, sideRun);
  expect((await workflow.get(parent.id))?.run?.runId).toBe(parentRun.runId);
  expect((await workflow.get(parent.id))?.messages.some((item) => item.id === "side")).toBe(false);
  expect((await workflow.get(attached.id))?.run?.runId).toBe(sideRun.runId);
  expect((await workflow.get(attached.id))?.title).toBe("Why this approach?");

  await runtime.close();
  const restored = (await harness(root)).workflow;
  expect(await restored.get(temporary.id)).toBeNull();
  expect((await restored.listSideConversations(parent.id, undefined)).map((item) => item.id)).toEqual([attached.id]);
  await restored.delete(parent.id);
  expect(await restored.get(attached.id)).toBeNull();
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

async function waitingTool() {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  const executing = run();
  const sourceRunId = executing.runId;
  const assistant: ChatMessage = {
    ...message("question", "assistant", ""),
    sourceRunId,
    toolCalls: [{ id: "ask", name: "ask_user_question", input: {}, executionOrigin: "yomni-plugin" }],
  };
  const answer: ChatMessage = {
    ...message("answer", "tool", "First choice"), toolCallId: "ask", sourceRunId,
  };
  await client.workflow.beginRun(draft.id, undefined, message("input"), executing);
  await client.workflow.saveToolExecution(draft.id, sourceRunId, { type: "prepared", assistant });
  await client.workflow.saveToolExecution(draft.id, sourceRunId, { type: "dispatched", callId: "ask" });
  const note: ChatMessage = {
    ...message(sourceRunId + ":activity:progress", "assistant", "Still checking"),
    sourceRunId, phase: "commentary", activityOrder: 1,
  };
  const call = { id: sourceRunId + ":edit", name: "cli.fileChange", input: { changes: [] } };
  const edit: ChatMessage = {
    ...message(call.id + ":call", "assistant", ""), sourceRunId, toolCalls: [call],
  };
  const result: ChatMessage = {
    ...message(call.id + ":result", "tool", "Applied"), sourceRunId, toolCallId: call.id,
  };
  return { client, id: draft.id, sourceRunId, assistant, answer, note, edit, result, call };
}

it("commits native progress and a completed file change while a plugin question is still waiting", async () => {
  const { client, id, sourceRunId, assistant, answer, note, edit, result } = await waitingTool();
  const before = (await client.runs.get(id))!.data.toolExecution;
  await client.workflow.appendToolTurn(id, [edit, result]);
  await client.workflow.appendToolTurn(id, [note]);
  const stored = (await client.runs.get(id))!;
  expect(stored.data.toolExecution).toEqual(before);
  expect(stored.data.run?.phase).toBe("tool");
  // A lost reply can cause persistence to retry the already committed pair.
  await client.workflow.appendToolTurn(id, [edit, result]);
  expect((await client.runs.get(id))!.revision).toBe(stored.revision);
  await expect(client.workflow.appendToolTurn(id, [edit, { ...result, content: "Different" }])).rejects.toThrow();
  await client.workflow.saveToolExecution(id, sourceRunId, { type: "result", message: answer });
  await client.workflow.appendToolTurn(id, [assistant, answer]);
  await client.workflow.finishRun(id, undefined, sourceRunId, "completed", message("final", "assistant"));
  await client.runtime.close();
  const reopened = await harness(client.root);
  const current = await reopened.workflow.get(id);
  expect(current?.toolExecution).toBeUndefined();
  expect(current?.run?.status).toBe("completed");
  expect(current?.messages.map(m => m.id)).toEqual([
    "input", edit.id, result.id, note.id, assistant.id, answer.id, "final",
  ]);
});

it("preserves a saved native result across interruption without replaying the outstanding question", async () => {
  const { client, id, assistant, edit, result } = await waitingTool();
  await client.workflow.appendToolTurn(id, [edit, result]);
  await client.runtime.close();
  const reopened = await harness(client.root);
  const interrupted = await reopened.workflow.get(id);
  expect(interrupted?.run?.status).toBe("interrupted");
  expect(interrupted?.toolExecution?.assistant.id).toBe(assistant.id);
  await reopened.workflow.recoverToolExecution(id, undefined);
  await reopened.workflow.recoverToolExecution(id, undefined);
  const current = await reopened.workflow.get(id);
  expect(current?.toolExecution).toBeUndefined();
  expect(current?.messages.slice(0, 4).map(m => m.id)).toEqual(["input", edit.id, result.id, assistant.id]);
  expect(current?.messages.filter(m => m.toolCallId === "ask")).toEqual([
    expect.objectContaining({ content: expect.stringContaining("EXECUTION_UNKNOWN") }),
  ]);
  expect(current?.messages.filter(m => m.toolCallId === result.toolCallId)).toHaveLength(1);
});

it("does not confuse a partial, foreign or overlapping tool round with independent native output", async () => {
  const { client, id, edit, result, note, assistant, answer, call } = await waitingTool();
  const before = (await client.runs.get(id))!;
  const other = randomUUID() as RunId;
  const bad: ChatMessage[][] = [
    [note, result], [edit], [result], [answer], [assistant, answer],
    [{ ...note, id: assistant.id }], [{ ...note, sourceRunId: other }],
    [{ ...note, toolCalls: assistant.toolCalls }], [{ ...message(note.id, "assistant"), sourceRunId: note.sourceRunId! }],
    [{ ...edit, sourceRunId: other }, result], [edit, { ...result, sourceRunId: other }],
    [edit, { ...result, toolCallId: "ask" }], [edit, { ...result, id: assistant.id }],
    [{ ...edit, toolCalls: [{ ...call, id: "ask" }] }, answer],
    [{ ...edit, toolCalls: [{ ...call, executionOrigin: "yomni-plugin" }] }, result],
  ];
  for (const messages of bad) await expect(client.workflow.appendToolTurn(id, messages)).rejects.toThrow();
  expect(await client.runs.get(id)).toEqual(before);
  expect((await client.records.get({ id }))?.messages.map(m => m.id)).toEqual(["input"]);
});

it("attributes a staged workspace input without replacing its completed progress", async () => {
  const { workflow } = await harness();
  const draft = await workflow.create(undefined);
  const execution = run();
  const input = {
    ...message("setup"),
    setupActivity: {
      runId: execution.runId, owner: "example.setup", title: "Setup", completedTitle: "Ready",
      status: "running" as const, steps: [],
    },
  };
  await workflow.stageSetup(draft.id, undefined, input);
  await workflow.updateSetupActivity(
    draft.id, undefined, input.id, { ...input.setupActivity, status: "done" },
    (await workflow.get(draft.id))!.recordRevision!,
  );
  const turnAgent = { reference: { source: "roles", id: "one" }, name: "One" };
  await workflow.beginRun(draft.id, undefined, { ...input, turnAgent }, execution, input.id);
  expect((await workflow.get(draft.id))?.messages).toMatchObject([
    { id: input.id, turnAgent, setupActivity: { status: "done" } },
  ]);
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

it("keeps an interruption and its hidden continuation after reopening the conversation", async () => {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  const first = { ...run(), startMessageId: "input" };
  await client.workflow.beginRun(draft.id, undefined, message("input"), first);
  await client.workflow.updateRun(draft.id, first.runId, { status: "interrupted" });
  const next = { ...run(), startMessageId: "continuation" };
  const continuation = {
    ...message("continuation", "system", ""),
    continuationOf: first.runId,
  };
  await client.workflow.beginRun(draft.id, undefined, continuation, next);
  await client.workflow.finishRun(
    draft.id, undefined, next.runId, "completed", message("answer", "assistant", "Continued"),
  );
  await expect(client.workflow.beginRun(draft.id, undefined, continuation, next))
    .rejects.toThrow("The interrupted run is no longer current");
  await client.runtime.close();
  const reopened = await harness(client.root);
  expect(await reopened.workflow.getForDisplay(draft.id)).toMatchObject({
    run: { runId: next.runId, status: "completed" },
    messages: [
      { id: "input", role: "user" },
      { content: "", runInterruption: { startMessageId: "input", status: "interrupted" } },
      { id: "continuation", role: "system", content: "", continuationOf: first.runId },
      { id: "answer", content: "Continued" },
    ],
  });
});

it.each(["running", "interrupted"] as const)("restores a %s model draft from committed deltas beyond the last saved step", async (status) => {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  const executing = { ...run(), startMessageId: "input" };
  await client.workflow.beginRun(draft.id, undefined, message("input"), executing);
  const journal = new SessionEventJournal(client.runs.journal);
  const delta = (type: "model.text.delta" | "model.thinking.delta", text: string, runId = executing.runId) =>
    journal.append({
      sessionId: draft.id,
      runId,
      type,
      source: "model",
      payload: { sessionId: draft.id, runId, type, delta: text },
    });
  await delta("model.text.delta", "Do not recover another run's output", run().runId);
  await delta("model.text.delta", "Saved step");
  const saved = message("step", "assistant", "Saved step");
  await client.workflow.appendToolTurn(draft.id, [saved]);
  await journal.append({
    sessionId: draft.id,
    runId: executing.runId,
    type: "run.step.saved",
    source: "kernel",
    payload: {
      sessionId: draft.id,
      runId: executing.runId,
      type: "run.step.saved",
      messages: [saved],
    },
  });
  await delta("model.text.delta", "Partial");
  await client.workflow.updateRunDraft(draft.id, executing.runId, { content: "Partial" });
  await delta("model.thinking.delta", "Reasoning in the journal");
  await delta("model.text.delta", " reply");
  if (status === "interrupted")
    await client.workflow.updateRun(draft.id, executing.runId, { status, updatedAt: new Date().toISOString() });
  await client.runtime.close();

  const reopened = await harness(client.root);
  expect(await reopened.workflow.get(draft.id)).toMatchObject({
    run: { status: "interrupted", content: "Partial reply" },
    messages: [
      { id: "input" },
      { id: "step" },
      {
        id: `interrupted-${executing.runId}`,
        sourceRunId: executing.runId,
        role: "assistant",
        outcome: "failed",
        content: "Partial reply",
        thinking: "Reasoning in the journal",
      },
    ],
  });
  await reopened.runtime.close();
  const reloaded = await harness(client.root);
  expect((await reloaded.workflow.get(draft.id))?.messages).toHaveLength(3);
});

it("does not duplicate history committed before a missing saved-step event", async () => {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  const executing = { ...run(), startMessageId: "input" };
  await client.workflow.beginRun(draft.id, undefined, message("input"), executing);
  await new SessionEventJournal(client.runs.journal).append({
    sessionId: draft.id,
    runId: executing.runId,
    type: "model.text.delta",
    source: "model",
    payload: {
      type: "model.text.delta",
      sessionId: draft.id,
      runId: executing.runId,
      delta: "Prepare a tool",
    },
  });
  const saved = {
    ...message("prepared-tool", "assistant", "Prepare a tool"),
    toolCalls: [{ id: "call", name: "read", input: {} }],
  };
  const result = {
    ...message("tool-result", "tool", "Result"),
    toolCallId: "call",
  };
  await client.workflow.appendToolTurn(draft.id, [saved, result]);
  await client.runtime.close();

  const reopened = await harness(client.root);
  const restored = await reopened.workflow.get(draft.id);
  expect(restored?.run?.status).toBe("interrupted");
  expect(restored?.messages.map((item) => item.id)).toEqual([
    "input", "prepared-tool", "tool-result",
  ]);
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

it("finishes a stopped run with each completed delegation report and its interrupted tool checkpoint", async () => {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  const executing = run();
  const report = (childId: string): ChatMessage => ({
    ...message(`delegate-report:${childId}:child-run`),
    delegationReport: {
      name: "Worker",
      status: "completed",
      report: "Completed worker result",
      sessionId: childId as typeof draft.id,
      runId: "child-run" as RunId,
      parentRunId: executing.runId,
    },
  });
  const delivered = report("delivered-child");
  const pending = report("pending-child");
  await client.workflow.beginRun(
    draft.id,
    undefined,
    message("input"),
    executing,
  );
  await client.workflow.appendToolTurn(draft.id, [delivered]);
  await client.workflow.saveToolExecution(draft.id, executing.runId, {
    type: "prepared",
    assistant: {
      ...message("tool-round", "assistant", ""),
      toolCalls: [{ id: "pending-call", name: "some-tool", input: {} }],
    },
  });
  await client.workflow.saveToolExecution(draft.id, executing.runId, {
    type: "dispatched",
    callId: "pending-call",
  });
  const last = message("cancelled-assistant", "assistant", "Partial answer");
  await expect(
    client.workflow.finishRun(
      draft.id,
      undefined,
      executing.runId,
      "completed",
      last,
      undefined,
      undefined,
      [pending],
    ),
  ).rejects.toThrow("Invalid delegation report for stopped run");
  const stop = () =>
    client.workflow.finishRun(
      draft.id,
      undefined,
      executing.runId,
      "cancelled",
      last,
      undefined,
      undefined,
      [delivered, pending, pending],
    );
  await stop();
  await stop(); // An uncertain acknowledgement must not replay the report.
  await client.runtime.close();

  const reopened = await harness(client.root);
  const state = (await reopened.workflow.get(draft.id))!;
  expect(state.run).toMatchObject({
    status: "cancelled",
    content: "Partial answer",
  });
  expect(state.toolExecution).toBeUndefined();
  expect(state.messages.map((item) => item.id)).toEqual([
    "input",
    delivered.id,
    "tool-round",
    expect.any(String),
    pending.id,
    last.id,
  ]);
  expect(state.messages[3]).toMatchObject({
    role: "tool",
    toolCallId: "pending-call",
    content: expect.stringContaining("EXECUTION_UNKNOWN"),
  });
  expect(state.messages[4]?.delegationReport).toEqual(pending.delegationReport);
});

it("keeps native tool image references through replay and reopen until the last conversation releases them", async () => {
  const client = await harness("", undefined, true);
  const file = { id: "attachment", name: "image-1.png", mimeType: "image/png", size: 68 };
  const sessions: SessionId[] = [];
  for (let i = 0; i < 2; i++) {
    const { id } = await client.workflow.create(undefined);
    const active = run();
    const sourceRunId = active.runId;
    const call = { id: sourceRunId + ":shot", name: "cli.Screenshot", input: {} };
    const pair: ChatMessage[] = [
      { ...message(call.id + ":call", "assistant", ""), sourceRunId, toolCalls: [call] },
      { ...message(call.id + ":result", "tool", "done"), sourceRunId, toolCallId: call.id,
        outcome: "completed", attachments: [file] },
    ];
    await client.workflow.beginRun(id, undefined, message("input"), active);
    await client.workflow.appendToolTurn(id, pair);
    await client.workflow.appendToolTurn(id, pair);
    await client.workflow.finishRun(id, undefined, sourceRunId, "completed", message("done", "assistant"));
    expect((await client.records.get({ id }))?.attachmentRefs).toEqual([file.id]);
    sessions.push(id);
  }
  expect(client.removedAttachments).toEqual([]);
  await client.runtime.close();
  const reopened = await harness(client.root, undefined, true);
  await reopened.workflow.delete(sessions[0]!);
  expect(reopened.removedAttachments).toEqual([]);
  const remaining = await reopened.workflow.get(sessions[1]!);
  expect(remaining?.messages.filter(item => item.role === "tool")).toMatchObject([{ attachments: [file] }]);
  await reopened.workflow.delete(sessions[1]!);
  expect(reopened.removedAttachments).toEqual([file.id]);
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

it("reads sidebar summaries and execution status without opening durable transcripts", async () => {
  const { workflow, records, runs } = await harness();
  const draft = await workflow.create(undefined);
  const workspace = { path: "saved-workspace", resourceId: "assigned-resource" };
  expect(await workflow.getWorkspaceMetadata(draft.id)).toEqual({});
  await records.create({
    id: draft.id,
    title: "Running conversation",
    initial: {
      messages: [message("large-result", "tool", "x".repeat(256 * 1024))],
      preferences: { references: { workflow: { workspaceBinding: workspace } } },
    },
  });
  const other = await records.create({ projectId: "other-project" });
  const removed = await records.create({ title: "Tombstone" });
  const lifecycle = { ...run(), content: "Active streaming response" };
  await runs.commit({
    sessionId: draft.id,
    expectedRevision: 0,
    data: { run: lifecycle, pendingInputs: [], pendingObservations: [] },
  });
  await records.remove({ id: removed.id, expectedRevision: removed.revision });
  const transcriptRead = vi.spyOn(ConversationRecordStore.prototype, "get");
  try {
    expect(await workflow.list(undefined)).toEqual([
      expect.objectContaining({
        id: draft.id,
        title: "Running conversation",
        run: expect.objectContaining({ runId: lifecycle.runId }),
      }),
    ]);
    expect(await workflow.getSummary(draft.id)).not.toHaveProperty("run.content");
    expect(await workflow.getWorkspaceMetadata(draft.id)).toEqual({ workspaceBinding: workspace });
    expect(await workflow.list("other-project")).toEqual([
      expect.objectContaining({ id: other.id }),
    ]);
    expect(await workflow.listRuns()).toEqual([
      { ...lifecycle, sessionId: draft.id },
    ]);
    expect(await workflow.getSummary(removed.id as SessionId)).toBeNull();
    expect(await workflow.getWorkspaceMetadata(removed.id as SessionId)).toBeNull();
    expect(transcriptRead).not.toHaveBeenCalled();
  } finally {
    transcriptRead.mockRestore();
  }
});

it("keeps historical output intact through preview, paging, rename, and the next run", async () => {
  const { root, workflow, records } = await harness();
  const draft = await workflow.create(undefined);
  const content = "x".repeat(65_535) + "😀" + "y".repeat(512 * 1024);
  const id = draft.id;
  await records.create({
    id,
    initial: { messages: [message("tool-result", "tool", content)] },
  });
  const preview = (await workflow.getForDisplay(id))?.messages[0];
  expect(preview?.id).toBe("tool-result");
  expect(preview?.toolOutputLength).toBe(content.length);
  expect(preview?.content.length).toBe(4096);
  expect(content.startsWith(preview!.content)).toBe(true);
  const first = await workflow.readToolOutput(id, "tool-result", 0);
  expect(first?.nextOffset).toBe(65_535);
  const parts = [first!.text];
  for (let offset = first!.nextOffset; offset !== null;) {
    const page = await workflow.readToolOutput(id, "tool-result", offset);
    expect(page?.text.length).toBeLessThanOrEqual(65_536);
    parts.push(page!.text);
    offset = page!.nextOffset;
  }
  expect(parts.join("") === content).toBe(true);
  expect(await workflow.readToolOutput(id, "tool-result", 65_536)).toBeNull();
  expect(
    await workflow.withScope({ sessionId: id }).readToolOutput(id, "tool-result", 0),
  ).toEqual(first);
  const anotherSession = randomUUID() as SessionId;
  expect(
    await workflow.withScope({ sessionId: anotherSession })
      .readToolOutput(id, "tool-result", 0),
  ).toBeNull();
  expect(
    await workflow.withScope({ projectId: "another-project" })
      .readToolOutput(id, "tool-result", 0),
  ).toBeNull();
  const outputQuery = { id, messageId: "tool-result", offset: 0 };
  expect(
    await records.readToolOutput!(outputQuery, { sessionId: anotherSession }),
  ).toBeNull();
  expect(
    await records.readToolOutput!(outputQuery, { projectId: "another-project" }),
  ).toBeNull();

  await workflow.update(id, { title: "Renamed" });
  await workflow.beginRun(id, undefined, message("next"), run());
  const journal = await readFile(
    join(root, "yomni.conversations", "records", id + ".jsonl"),
    "utf8",
  );
  const [, rename, start] = journal.trim().split("\n").map((line) =>
    JSON.parse(line).action.value,
  );
  expect(rename.patch.title).toBe("Renamed");
  expect(rename).not.toHaveProperty("messages");
  expect(start).not.toHaveProperty("messages");
  expect(start.appendMessages).toEqual([expect.objectContaining({ id: "next" })]);
  expect((await workflow.get(id))?.messages[0]?.content === content).toBe(true);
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

it.each([
  ["completed", false],
  ["cancelled", false],
  ["cancelled", true],
] as const)("retains the original user link after %s, edit, resend and reopen (workspace setup: %s)", async (status, setup) => {
  const first = await harness();
  const draft = await first.workflow.create(undefined);
  const original = run();
  await first.workflow.beginRun(draft.id, undefined, message("original-user"), original);
  await first.workflow.finishRun(draft.id, undefined, original.runId, status, message("old-reply", "assistant"));
  const preview = await first.workflow.previewMessageDeletion(draft.id, undefined, "original-user");
  await first.workflow.deleteMessageTurn(draft.id, undefined, "original-user", preview.revision, {
    content: "edited content",
    attachmentIds: [],
  });
  await first.runtime.close();

  const second = await harness(first.root);
  const edited = { ...message("edited-user"), content: "edited content" };
  const retry = run();
  if (setup) await second.workflow.stageSetup(draft.id, undefined, {
    ...edited,
    setupActivity: {
      runId: retry.runId, owner: "example.setup", title: "Setup", completedTitle: "Ready",
      status: "running", steps: [],
    },
  });
  const started = await second.workflow.beginRun(draft.id, undefined, edited, retry, setup ? edited.id : undefined);
  expect(started.messages[0]?.previousLinkIds).toEqual(["original-user"]);
  await second.workflow.finishRun(draft.id, undefined, retry.runId, "completed", message("new-reply", "assistant"));
  await second.runtime.close();

  const third = await harness(first.root);
  const saved = await third.workflow.get(draft.id);
  expect(saved?.messages.map(({ id }) => id)).toEqual(["edited-user", "new-reply"]);
  expect(saved?.messages[0]?.previousLinkIds).toEqual(["original-user"]);
  expect(saved).not.toHaveProperty("pendingMessageLinkReplacement");
});

it.each(["seed", "generated", "manual"])("clears only the automatic title on first recall (%s)", async (source) => {
  const { workflow } = await harness();
  const draft = await workflow.create(undefined);
  const active = run();
  const question = { ...message("first"), content: "A cancelled question with a title longer than 32 characters" };
  await workflow.beginRun(draft.id, undefined, question, active);
  if (source !== "seed")
    expect(await workflow.applyRunTitle(draft.id, question.id, "Cancelled question", "generated")).toBe(true);
  await workflow.finishRun(draft.id, undefined, active.runId, "cancelled");
  if (source === "manual") await workflow.update(draft.id, { title: "Custom title" });
  expect(await workflow.retractCancelledInput(draft.id, undefined, active.runId, "first")).toBe(true);
  expect((await workflow.get(draft.id))?.title).toBe(source === "manual" ? "Custom title" : "");
  await workflow.beginRun(draft.id, undefined, message("replacement"), run());
  expect(await workflow.applyRunTitle(draft.id, question.id, "Stale name", "agent")).toBe(false);
  expect((await workflow.get(draft.id))?.title).toBe(source === "manual" ? "Custom title" : "replacement");
});

it("recalls a cancelled suffix and retains earlier pending observations across restart", async () => {
  const client = await harness();
  const draft = await client.workflow.create(undefined);
  const earlier = run();
  const observation = {
    runId: earlier.runId, startMessageId: "previous", endMessageId: "reply",
    selection: { profileId: "model", model: "test", reasoningEffort: "none" as const },
  };
  await client.workflow.beginRun(draft.id, undefined, message("previous"), earlier);
  await client.workflow.finishRun(draft.id, undefined, earlier.runId, "completed",
    message("reply", "assistant"), undefined, observation);
  const next = run();
  await client.workflow.beginRun(draft.id, undefined, message("cancel"), next);
  await client.workflow.finishRun(draft.id, undefined, next.runId, "cancelled");
  expect(await client.workflow.retractCancelledInput(draft.id, undefined, next.runId, "cancel")).toBe(true);
  await client.runtime.close();
  const reopened = await harness(client.root);
  const saved = await reopened.workflow.get(draft.id);
  expect(saved?.messages.map(({ id }) => id)).toEqual(["previous", "reply"]);
  expect(saved?.pendingObservations).toEqual([observation]);
  await reopened.workflow.acknowledgeObservation(draft.id, undefined, earlier.runId);
  expect((await reopened.workflow.get(draft.id))?.pendingObservations).toEqual([]);
});

it.each(["reasoning", "answer", "tool", "wrong-run"] as const)(
  "retracts only its cancelled input while preserving %s",
  async (condition) => {
    const client = await harness();
    const draft = await client.workflow.create(undefined);
    const active = run();
    await client.workflow.beginRun(draft.id, undefined, message("cancelled-input"), active);
    await client.workflow.finishRun(draft.id, undefined, active.runId, "cancelled", {
      ...message("end", "assistant"),
      content: condition === "answer" ? "visible answer" : "",
      ...(condition === "tool" ? { toolCalls: [{ id: "tool", name: "read", input: {} }] } : { thinking: "reasoning only" }),
    });
    const result = await client.workflow.retractCancelledInput(
      draft.id, undefined,
      condition === "wrong-run" ? randomUUID() as RunId : active.runId,
      "cancelled-input",
    );
    expect(result).toBe(condition === "reasoning");
    const after = await client.workflow.get(draft.id);
    expect(after?.messages.map(({ id }) => id)).toEqual(
      condition === "reasoning" ? [] : ["cancelled-input", "end"],
    );
    if (result)
      await expect(client.workflow.retractCancelledInput(draft.id, undefined, active.runId, "cancelled-input")).resolves.toBe(false);
  },
);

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

it.each(["reconcile", "reopen", "state-write-fault"] as const)("restores a durably started queued input before execution on %s", async (recovery) => {
  let client = await harness("", undefined, true);
  const draft = await client.workflow.create(undefined);
  const previous = run();
  await client.workflow.beginRun(draft.id, undefined, message("initial"), previous);
  const first = message("first-queued");
  const queued = {
    ...message("recovered-queued", "user", "original\r\ninput"),
    attachments: [{ id: "attachment", name: "draft.txt", mimeType: "text/plain", size: 14 }],
    queueTiming: "steer" as const,
    queueSelection: { profileId: "profile", model: "fixture", reasoningEffort: "high" as const },
  } satisfies ChatMessage;
  const last = message("last-queued");
  for (const input of [first, queued, last])
    await client.workflow.queueInput(draft.id, undefined, input);
  await client.workflow.finishRun(draft.id, undefined, previous.runId, "completed", message("previous-answer", "assistant"));
  const attempted: RunLifecycle = { ...run(), status: "starting", startMessageId: queued.id };
  const claim = await client.workflow.claimQueuedInput(draft.id, undefined, queued.id);
  await client.workflow.beginRun(draft.id, undefined, claim, attempted, queued.id);
  const committed = await client.runs.get(draft.id);
  expect(committed?.data.queuedStart).toEqual({ runId: attempted.runId, message: queued, precedingIds: [first.id] });
  expect(committed?.data.pendingInputs.map(({ id }) => id)).toEqual([first.id, last.id]);
  expect(await client.workflow.get(draft.id)).not.toHaveProperty("queuedStart");

  if (recovery === "state-write-fault") {
    const failure = vi.spyOn(executionJson, "writeJson").mockRejectedValueOnce(
      new Error("Disk write failed while restoring queue after history commit"),
    );
    try {
      await expect(client.workflow.reconcileUnstartedRun(draft.id, undefined, attempted.runId))
        .rejects.toThrow(/Disk write failed while restoring queue/);
    } finally {
      failure.mockRestore();
    }
    expect((await client.records.get({ id: draft.id }))?.messages.map(({ id }) => id))
      .toEqual(["initial", "previous-answer"]);
    const durable = JSON.parse(await readFile(
      join(client.root, "yomni.run-state", "state", `${draft.id}.state.json`),
      "utf8",
    ));
    expect(durable.data.queuedStart?.message).toEqual(queued);
  }
  if (recovery !== "reconcile") {
    await client.runtime.close();
    client = await harness(client.root, undefined, true);
  } else {
    await expect(client.workflow.reconcileUnstartedRun(draft.id, undefined, attempted.runId)).resolves.toBe("reconciled");
    await client.workflow.releaseQueuedInput(draft.id, queued.id);
  }

  const outcome = await client.workflow.get(draft.id);
  expect(outcome?.pendingInputs?.map(({ id }) => id)).toEqual([first.id, queued.id, last.id]);
  expect(outcome?.pendingInputs?.[1]).toMatchObject({ ...queued, queueFailure: { retryOnly: true } });
  expect(outcome?.run?.status).toBe("failed");
  expect(outcome?.messages.map(({ id }) => id)).toEqual(["initial", "previous-answer"]);
  expect(await client.workflow.readPendingInputs(draft.id, true, undefined, "steer")).toMatchObject({ messages: [] });
  await expect(client.workflow.reconcileUnstartedRun(draft.id, undefined, attempted.runId)).resolves.toBe("terminal");

  await client.workflow.changeQueuedInput(draft.id, undefined, queued.id, { content: "edited retry" });
  const retry: RunLifecycle = { ...run(), status: "starting", startMessageId: queued.id };
  const retryInput = await client.workflow.claimQueuedInput(draft.id, undefined, queued.id);
  await client.workflow.beginRun(draft.id, undefined, retryInput, retry, queued.id);
  await client.workflow.updateRun(draft.id, retry.runId, { status: "running" });
  await expect(client.workflow.reconcileUnstartedRun(draft.id, undefined, retry.runId)).resolves.toBe("conflict");
  const started = await client.workflow.get(draft.id);
  expect(started?.pendingInputs?.map(({ id }) => id)).toEqual([first.id, last.id]);
  expect(started?.messages.filter(({ id }) => id === queued.id)).toEqual([{ ...queued, content: "edited retry" }]);
  expect((await client.runs.get(draft.id))?.data).not.toHaveProperty("queuedStart");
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

it("remembers work mode for this conversation only, even after the first send and restart", async () => {
  const { workflow, root } = await harness();
  const draft = await workflow.create(undefined);
  const other = await workflow.create(undefined);
  await workflow.update(draft.id, { workMode: "office" });
  await workflow.appendMessage(draft.id, message("report"));
  await workflow.appendMessage(other.id, message("coding"));
  const reopened = (await harness(root)).workflow;
  expect((await reopened.get(draft.id))?.workMode).toBe("office");
  expect((await reopened.get(other.id))?.workMode).toBeUndefined();
  await reopened.update(draft.id, { workMode: "coding" });
  expect((await reopened.get(draft.id))?.workMode).toBe("coding");
});

it("recovers only unstarted queued admissions while preserving an unconfirmed handover across two reopens", async () => {
  let client = await harness("", undefined, true);
  const makeAttempt = async (dispatched: boolean) => {
    const { id } = await client.workflow.create(undefined);
    const previous = run();
    await client.workflow.beginRun(id, undefined, message("first"), previous);
    const queued = {
      ...message("same-queue-id", "user", "same text"),
      queueTiming: "after-turn" as const,
      queueSelection: { profileId: "codex", model: "saved-model", reasoningEffort: "high" as const },
    };
    await client.workflow.queueInput(id, undefined, queued);
    await client.workflow.finishRun(id, undefined, previous.runId, "completed", message("prior", "assistant"));
    const claimed = await client.workflow.claimQueuedInput(id, undefined, queued.id);
    const attempt: RunLifecycle = { ...run(), status: "starting", startMessageId: queued.id };
    await client.workflow.beginRun(id, undefined, claimed, attempt, queued.id);
    if (dispatched) await client.workflow.updateRun(id, attempt.runId, { status: "running" });
    return { id, queued, attempt };
  };
  const unsent = await makeAttempt(false);
  const handed = await makeAttempt(true);
  for (let restart = 0; restart < 2; restart++) {
    await client.runtime.close();
    client = await harness(client.root, undefined, true);
    const held = await client.workflow.get(unsent.id);
    expect(held?.pendingInputs).toEqual([
      expect.objectContaining({ ...unsent.queued, queueFailure: expect.objectContaining({ retryOnly: true }) }),
    ]);
    expect(held?.messages.map(m => m.id)).toEqual(["first", "prior"]);
    expect(held?.run).toMatchObject({ status: "failed", runId: unsent.attempt.runId });
    const interrupted = await client.workflow.get(handed.id);
    expect(interrupted?.pendingInputs ?? []).toEqual([]);
    expect(interrupted?.messages.map(m => m.id)).toEqual(["first", "prior", handed.queued.id]);
    expect(interrupted?.run).toMatchObject({ status: "interrupted", runId: handed.attempt.runId });
    await expect(client.workflow.reconcileUnstartedRun(handed.id, undefined, unsent.attempt.runId))
      .resolves.toBe("conflict");
    await expect(client.workflow.reconcileUnstartedRun(handed.id, undefined, handed.attempt.runId))
      .resolves.toBe("terminal");
    expect((await client.runs.get(handed.id))?.data.queuedStart).toBeUndefined();
  }
  const next = run();
  await client.workflow.beginRun(handed.id, undefined, message("newer"), next);
  await expect(client.workflow.reconcileUnstartedRun(handed.id, undefined, handed.attempt.runId))
    .resolves.toBe("conflict");
  expect((await client.workflow.get(handed.id))?.run).toMatchObject({ runId: next.runId, status: "running" });
});
