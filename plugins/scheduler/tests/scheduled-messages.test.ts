import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type {
  PluginContext,
  ServiceCallContext,
  ServiceCallScope,
} from "@yomni/contracts/plugin";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import type { RunSchedulingOperations } from "@yomni/contracts/run-execution";
import { SCHEDULE_CHAT_MESSAGE_PERMISSION } from "@yomni/contracts";
import { ConversationRunBridge } from "../../runs/src/conversation-input";
import { ScheduledMessages } from "../src/scheduled-messages";
import {
  dispatchDue,
  reconcileRuns,
  ScheduleStore,
  updateJob,
} from "../src/store";
import { editSchedule } from "../src/editor";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "yomni-scheduled-messages-"));
  directories.push(dir);
  const path = join(dir, "schedules.json");
  const store = new ScheduleStore(path);
  await store.initialize();
  const controller = new AbortController();
  const signal = controller.signal;
  const original = randomUUID();
  const projectId = "target-project";
  let busy = false;
  const conversations = new Map<string, ConversationWorkflowSnapshot>();
  const createConversation = (id: string, project = projectId) =>
    ({
      id,
      projectId: project,
      updatedAt: "now",
      createdAt: "now",
      messages: [],
    }) as unknown as ConversationWorkflowSnapshot;
  conversations.set(original, createConversation(original));
  const create = vi.fn(async () => {
    const id = randomUUID();
    const conversation = createConversation(id);
    conversations.set(id, conversation);
    return conversation;
  });
  const start = vi.fn(
    async (input: {
      sessionId: string;
      content: string;
      selection: { profileId: string; model: string };
    }) => {
      const runId = randomUUID();
      const record = conversations.get(input.sessionId)!;
      conversations.set(input.sessionId, {
        ...record,
        run: { runId, status: "running" },
      } as ConversationWorkflowSnapshot);
      return { runId };
    },
  );
  const newBridge = () =>
    new ConversationRunBridge({
      conversations: {
        get: async (id: string) => conversations.get(id) ?? null,
      },
      runs: () => ({
        start,
        isSessionBusy: async (id: string) =>
          busy || conversations.get(id)?.run?.status === "running",
      }),
      receiptPath: join(dir, "receipts.json"),
    } as unknown as ConstructorParameters<typeof ConversationRunBridge>[0]);
  let bridge = newBridge();
  await bridge.initialize();
  const host = {
    signal,
    services: {
      workflowQuery: {
        call: async (_: string, input: { args: [string] }) =>
          conversations.get(input.args[0]) ?? null,
      },
      workflowWrite: { call: create },
      conversationRuns: {
        call: async (
          method: string,
          input: unknown,
          scope: ServiceCallScope,
        ) => {
          const context = {
            ...scope,
            signal,
            caller: "scheduler",
            authorizationSignal: signal,
          } as ServiceCallContext;
          return method === "start"
            ? bridge.submit(input, context)
            : bridge.status(input, context);
        },
      },
    },
  } as unknown as PluginContext;
  const target = vi.fn(async (projectId, sessionId, selection) => ({
    projectId,
    sessionId,
    selection,
  }));
  const inspect = vi.fn(async () => ({
    busy: false,
    outcome: "unknown" as const,
  }));
  const bind = (store: ScheduleStore) =>
    new ScheduledMessages(host, store, {
      target,
      inspect,
    } as unknown as RunSchedulingOperations);
  const owner = bind(store);
  const context = (sessionId?: string, project = projectId) =>
    ({
      projectId: project,
      sessionId,
      signal,
      caller: "conversation-views",
      callerAuthority: {
        signal,
        grantedPermissions: [SCHEDULE_CHAT_MESSAGE_PERMISSION],
        available: () => true,
      },
    }) as unknown as ServiceCallContext;
  const due = Date.now() + 60_000;
  const data = (content: string) => ({
    id: randomUUID(),
    selection: {
      profileId: "connection-A",
      model: "model-A",
      reasoningEffort: "none",
    },
    content,
    at: new Date(due).toISOString(),
  });
  const schedule = (
    item: ReturnType<typeof data>,
    id?: string,
    project?: string,
  ) => owner.service().methods.create!.call(item, context(id, project));
  const tick = (at: number, current = store, dispatcher = owner) =>
    dispatchDue(current, (job) => dispatcher.start(job, signal), signal, at);
  const observe = () =>
    reconcileRuns(store, inspect, signal, (job) => owner.status(job, signal));
  const complete = (id: string) => {
    const record = conversations.get(id)!;
    conversations.set(id, {
      ...record,
      run: { ...record.run!, status: "completed" },
    });
  };
  return {
    path,
    store,
    owner,
    bind,
    signal,
    original,
    projectId,
    target,
    schedule,
    data,
    create,
    start,
    due,
    tick,
    observe,
    complete,
    setBusy: (value: boolean) => {
      busy = value;
    },
    restartBridge: async () => {
      bridge = newBridge();
      await bridge.initialize();
    },
  };
}

it("preserves the chosen model and original chat through due time, busy wait, and serialized delivery", async () => {
  const f = await fixture();
  const first = f.data("first message"),
    second = f.data("second message");
  await expect(f.schedule(first, f.original, "other-project")).rejects.toThrow(
    "unavailable",
  );
  await Promise.all([
    f.schedule(first, f.original),
    f.schedule(first, f.original),
    f.schedule(second, f.original),
  ]);
  expect(await f.store.list()).toHaveLength(2);
  await f.tick(f.due - 1);
  expect(f.start).not.toHaveBeenCalled();
  f.setBusy(true);
  await f.tick(f.due);
  expect(
    (await f.store.list()).map(({ status, history }) => [status, history]),
  ).toEqual([
    ["active", []],
    ["active", []],
  ]);
  f.setBusy(false);
  await Promise.all([f.tick(f.due), f.tick(f.due)]);
  expect(f.start).toHaveBeenCalledTimes(1);
  f.complete(f.original);
  await f.observe();
  await f.tick(f.due + 1);
  expect(
    f.start.mock.calls.map(([input]) => [
      input.sessionId,
      input.content,
      input.selection.model,
    ]),
  ).toEqual([
    [f.original, "first message", "model-A"],
    [f.original, "second message", "model-A"],
  ]);
  expect(f.create).not.toHaveBeenCalled();
});

it("creates a new chat only after due time and preserves scope for reschedule and cancellation", async () => {
  const f = await fixture();
  const deferred = f.data("new chat"),
    removed = f.data("cancelled");
  await f.schedule(deferred);
  await f.schedule(removed, f.original);
  await updateJob(f.store, "remove", removed.id, f.projectId);
  const rescheduled = new Date(f.due + 60_000).toISOString();
  await editSchedule(f.store, deferred.id, f.projectId, {
    title: "new chat",
    prompt: "new chat",
    at: rescheduled,
  });
  await f.tick(f.due);
  expect(f.create).not.toHaveBeenCalled();
  const reopened = new ScheduleStore(f.path);
  await reopened.initialize();
  await f.tick(Date.parse(rescheduled) + 1, reopened, f.bind(reopened));
  expect(f.create).toHaveBeenCalledTimes(1);
  expect(f.start).toHaveBeenCalledTimes(1);
  expect(f.start.mock.calls[0]![0].sessionId).not.toBe(f.original);
  expect((await reopened.list())[0]!.target.sessionId).toBe(
    f.start.mock.calls[0]![0].sessionId,
  );
});

it("keeps an interrupted dispatch for review without replaying a durably accepted send", async () => {
  const f = await fixture();
  const item = f.data("interrupted handoff");
  await f.schedule(item, f.original);
  const dispatching = await f.store.update((jobs) => {
    jobs[0]!.status = "dispatching";
    return jobs[0]!;
  });
  const accepted = await f.owner.start(dispatching, f.signal);
  const reopened = new ScheduleStore(f.path);
  await reopened.initialize();
  await f.tick(f.due, reopened, f.bind(reopened));
  expect((await reopened.list())[0]).toMatchObject({
    status: "paused",
    uncertain: true,
  });
  await f.restartBridge();
  const recovered = await f.bind(reopened).start(dispatching, f.signal);
  expect(recovered).toEqual(accepted);
  expect(f.start).toHaveBeenCalledTimes(1);
});
