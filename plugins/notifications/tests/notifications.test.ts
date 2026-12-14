import { afterEach, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { PluginRuntime, type PluginSource } from "@yomni/plugin-host";
import {
  NotificationsClient,
  NotificationPublisherClient,
  NotificationPendingClient,
} from "@yomni/plugin-sdk/notifications";
import { createNotificationActions } from "@yomni/plugin-sdk/notification-actions";
import {
  NOTIFICATIONS_QUERY,
  NOTIFICATIONS_MANAGEMENT,
  NOTIFICATIONS_PUBLISHER,
  NOTIFICATIONS_PENDING,
  NOTIFICATION_ACTIONS,
  NOTIFICATION_REQUESTS,
} from "@yomni/contracts/notifications-entry";
import { PLATFORM_TASKS_CATALOG_CONTRACT } from "@yomni/contracts/plugin-catalog";
import { RUN_EXECUTION_QUERY } from "@yomni/contracts/run-execution";
import { CONVERSATION_WORKFLOW_QUERY } from "@yomni/contracts/conversation-workflow";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-notifications-owner-")),
    enabled = new Set([
      "yomni.notifications",
      "example.publisher",
      "example.ui",
      "yomni.plugins",
    ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  cleanup.push(async () => {
    await runtime.close();
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw new Error("Unexpected notification fixture cleanup directory");
    await rm(root, { recursive: true, force: true });
  });
  runtime.add(await builtSource("notifications"));
  const actions: { input: unknown; project?: string; session?: string }[] = [];
  runtime.add({
    manifest: {
      id: "example.publisher",
      name: "Publisher",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.notifications.show", "yomni.notifications.manage"],
      optionalPermissions: ["yomni.notifications.manage"],
      declarations: {},
      provides: { "example.publisher.actions": NOTIFICATION_ACTIONS },
      consumes: {
        publish: { ...NOTIFICATIONS_PUBLISHER, autoBind: true },
        pending: { ...NOTIFICATIONS_PENDING, autoBind: true },
      },
    },
    load: async () => ({
      activate: async (host) => ({
        services: {
          "example.publisher.actions": createNotificationActions(host, {
            confirm: async (input, context) => {
              actions.push({
                input,
                ...(context.projectId ? { project: context.projectId } : {}),
                ...(context.sessionId ? { session: context.sessionId } : {}),
              });
            },
          }),
        },
      }),
    }),
  });
  runtime.add({
    manifest: {
      id: "example.ui",
      name: "Inbox",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.notifications.read", "yomni.notifications.manage"],
      declarations: {},
      consumes: {
        query: { ...NOTIFICATIONS_QUERY, autoBind: true },
        management: { ...NOTIFICATIONS_MANAGEMENT, autoBind: true },
      },
    },
    load: async () => ({ activate: async () => ({}) }),
  });
  let taskReaders = 0;
  const taskPermissions = [
    {
      id: "yomni.plugins.presentation.read",
      title: "Read task activity",
      description: "Read task activity",
      scope: "global" as const,
    },
  ];
  runtime.add({
    manifest: {
      id: "yomni.plugins",
      name: "Tasks",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.plugins.presentation.read"],
      contributions: ["services", "permissions"],
      declarations: { provides: { permissions: taskPermissions } },
      provides: { "yomni.plugins.catalog": PLATFORM_TASKS_CATALOG_CONTRACT },
    },
    load: async () => ({
      activate: async () => ({
        permissions: taskPermissions,
        services: {
          "yomni.plugins.catalog": {
            ...PLATFORM_TASKS_CATALOG_CONTRACT,
            methods: {
              list: {
                requiredPermissions: ["yomni.plugins.presentation.read"],
                call: async () => runtime.tasks.list(),
              },
            },
            events: {
              changed: {
                requiredPermissions: ["yomni.plugins.presentation.read"],
                subscribe: (emit) => {
                  taskReaders++;
                  const off = runtime.tasks.subscribe(() => emit(null));
                  return () => {
                    taskReaders--;
                    off();
                  };
                },
              },
            },
          },
        },
      }),
    }),
  });
  await runtime.reconcile(enabled);
  expect(
    runtime
      .list()
      .filter((row) => row.state !== "active")
      .map((row) => row.error),
  ).toEqual([]);
  const ui = () =>
    new NotificationsClient({
      query: runtime.serviceHandle("example.ui", "query")!,
      management: runtime.serviceHandle("example.ui", "management")!,
    });
  const publisher = (scope?: import("@yomni/contracts").ServiceCallScope) =>
    new NotificationPublisherClient(
      runtime.serviceHandle("example.publisher", "publish")!,
      scope,
    );
  return {
    root,
    runtime,
    enabled,
    ui,
    publisher,
    actions,
    taskReaders: () => taskReaders,
  };
}

test("owns durable projectless history, concurrent deduplication and preferences without business providers", async () => {
  const f = await fixture();
  const [a, b] = await Promise.all([
    f.publisher().publish({ title: "Ready", body: "Report", key: "result" }),
    f.publisher().publish({ title: "Ready", body: "Report", key: "result" }),
  ]);
  expect(a.id).toBe(b.id);
  expect(a.source).toBe("example.publisher");
  expect(a.projectId).toBeUndefined();
  const related = await f
    .publisher({ projectId: "project" })
    .publish({ title: "Related", body: "Report", key: "result" });
  expect(related.id).not.toBe(a.id);
  await f.ui().preferences({
    desktop: false,
    sound: true,
    doNotDisturb: true,
    mutedSources: ["example.publisher"],
  });
  const until = Date.now() + 60_000;
  await f.ui().preferences({
    desktop: false,
    sound: true,
    doNotDisturb: true,
    quietUntil: until,
    mutedKinds: ["result", "approval"],
    mutedSources: ["example.publisher"],
  });
  const old = f.ui();
  await f.runtime.reconcile(new Set());
  await expect(old.snapshot()).rejects.toThrow();
  await f.runtime.reconcile(f.enabled);
  expect((await f.ui().snapshot()).items).toHaveLength(2);
  expect((await f.ui().snapshot()).preferences).toMatchObject({
    desktop: false,
    doNotDisturb: true,
    quietUntil: until,
    mutedKinds: ["result", "approval"],
  });
  expect(
    f.runtime
      .list()
      .some((row) =>
        ["yomni.projects", "yomni.runs", "yomni.models"].includes(
          row.manifest.id,
        ),
      ),
  ).toBe(false);
});

test("timed quiet mode resumes delivery without resetting event filters", async () => {
  const f = await fixture();
  const { preferences } = await f.ui().snapshot();
  await f.ui().preferences({
    ...preferences,
    doNotDisturb: true,
    quietUntil: Date.now() + 80,
    mutedKinds: ["question"],
  });
  await expect
    .poll(async () => (await f.ui().snapshot()).preferences.doNotDisturb)
    .toBe(false);
  const resumed = (await f.ui().snapshot()).preferences;
  expect(resumed.quietUntil).toBeUndefined();
  expect(resumed.mutedKinds).toEqual(["question"]);
});

test("invokes source-owned actions through a clone service and reports stopped sources", async () => {
  const f = await fixture(),
    sessionId = "00000000-0000-4000-8000-000000000001";
  const record = await f
    .publisher({ projectId: "project", sessionId })
    .publish({
      title: "Confirm",
      body: "Review",
      pending: true,
      target: { type: "conversation", sessionId },
      interaction: { actions: [{ id: "confirm", label: "Continue" }] },
    });
  await f.ui().action(record.id, "confirm", { selected: [], text: "" });
  expect(f.actions).toEqual([
    {
      input: {
        id: "confirm",
        notificationId: record.id,
        values: { selected: [], text: "" },
      },
      project: "project",
      session: sessionId,
    },
  ]);
  await expect(f.ui().change(record.id, "remove")).rejects.toThrow("Resolve");
  f.enabled.delete("example.publisher");
  await f.runtime.reconcile(f.enabled);
  await expect(
    f.ui().action(record.id, "confirm", { selected: [], text: "" }),
  ).rejects.toThrow();
  f.enabled.add("example.publisher");
  await f.runtime.reconcile(f.enabled);
  await expect(
    f.ui().action(record.id, "confirm", { selected: [], text: "" }),
  ).rejects.toThrow();
});

test("pending requests settle on explicit close or activity cancellation while their publisher stays active", async () => {
  const f = await fixture(),
    activity = new AbortController();
  const client = new NotificationPendingClient(
    f.runtime.serviceHandle("example.publisher", "pending")!,
    { signal: activity.signal },
  );
  const first = await client.open({
    title: "Answer needed",
    body: "Choose a direction",
  });
  expect((await f.ui().snapshot()).items[0]?.pending).toBe(true);
  await first.close();
  await first.close();
  await expect
    .poll(
      async () =>
        (await f.ui().snapshot()).items.find(
          (item) => item.id === first.notice.id,
        )?.pending,
    )
    .toBe(false);
  const second = await client.open({
    title: "Next answer",
    body: "Keep working",
  });
  activity.abort();
  await expect
    .poll(
      async () =>
        (await f.ui().snapshot()).items.find(
          (item) => item.id === second.notice.id,
        )?.pending,
    )
    .toBe(false);
  expect(f.runtime.available("example.publisher")).toBe(true);
});

test("public task activity preserves completion/failure policy and ignores cancelled work", async () => {
  const f = await fixture();
  await expect.poll(f.taskReaders).toBe(1);
  let complete!: () => void;
  const run = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const id = f.runtime.startTask({
    owner: "example.publisher",
    title: "Export finished",
    binding: {},
    scope: "plugin",
    signal: f.runtime.lifetime("example.publisher").signal,
    presentation: {
      ownerLabel: "Exporter",
      locale: "en",
      notify: "on-complete",
    },
    run: async () => {
      await run;
      return "done";
    },
  });
  await expect.poll(() => f.runtime.tasks.snapshot(id).status).toBe("running");
  complete();
  await f.runtime.tasks.result(id);
  await expect.poll(async () => (await f.ui().snapshot()).items.length).toBe(1);
  expect((await f.ui().snapshot()).items[0]).toMatchObject({
    title: "Task completed",
    body: "Export finished",
    source: "example.publisher",
    sourceLabel: "Exporter",
    key: `task:${id}`,
  });
  const failure = f.runtime.startTask({
    owner: "example.publisher",
    title: "Export failed",
    binding: {},
    scope: "plugin",
    signal: f.runtime.lifetime("example.publisher").signal,
    presentation: { notify: "on-failure", locale: "zh-CN" },
    run: async () => {
      throw new Error("offline");
    },
  });
  await expect(f.runtime.tasks.result(failure)).rejects.toThrow("TASK_FAILED");
  await expect.poll(async () => (await f.ui().snapshot()).items.length).toBe(2);
  expect(
    (await f.ui().snapshot()).items.find(
      (item) => item.key === `task:${failure}`,
    )?.title,
  ).toBe("任务失败");
  const cancel = new AbortController();
  const cancelled = f.runtime.startTask({
    owner: "example.publisher",
    title: "Cancelled",
    binding: {},
    scope: "plugin",
    signal: cancel.signal,
    presentation: { notify: "on-complete" },
    run: async (context) => {
      await new Promise<void>((resolve) =>
        context.signal.addEventListener("abort", () => resolve(), {
          once: true,
        }),
      );
    },
  });
  await expect
    .poll(() => f.runtime.tasks.snapshot(cancelled).status)
    .toBe("running");
  cancel.abort();
  await expect(f.runtime.tasks.result(cancelled)).rejects.toThrow(
    "TASK_CANCELLED",
  );
  expect((await f.ui().snapshot()).items).toHaveLength(2);
});

test("marks only a visible active conversation read and keeps center presentation stable during hover", async () => {
  const f = await fixture(),
    sessionId = "00000000-0000-4000-8000-000000000001";
  const record = await f.publisher({ sessionId }).publish({
    title: "Reply",
    body: "Complete",
    target: { type: "conversation", sessionId },
  });
  await f
    .ui()
    .context({ clientId: "view", focused: true, visible: true, sessionId });
  expect(
    (await f.ui().snapshot()).items.find((item) => item.id === record.id)?.read,
  ).toBe(true);
  await f.ui().center("view", true, { x: 4, y: 6, width: 20, height: 20 });
  await f.ui().preview("view", true);
  await f.ui().preview("view", false);
  expect(await f.ui().overlay("view")).toMatchObject({
    mode: "center",
    visible: true,
  });
  await f.ui().center("view", false);
  await f.ui().preview("view", true);
  await f.ui().preview("view", false);
  await expect
    .poll(async () => (await f.ui().overlay("view")).visible)
    .toBe(false);
  expect(await f.ui().change(record.id, "open", "view")).toMatchObject({
    clientId: "view",
    target: { type: "conversation", sessionId },
  });
});

test("view suppression requires exact optional project, session, focus and visibility", async () => {
  const f = await fixture(),
    sessionId = "00000000-0000-4000-8000-000000000001";
  const title = {
    title: "Reply",
    body: "Ready",
    target: { type: "conversation" as const, sessionId },
  };
  const selected = await f
    .publisher({ projectId: "a", sessionId })
    .publish(title);
  const otherProject = await f
    .publisher({ projectId: "b", sessionId })
    .publish(title);
  const unbound = await f.publisher({ sessionId }).publish(title);
  await f.ui().context({
    clientId: "page",
    focused: true,
    visible: true,
    projectId: "a",
    sessionId,
  });
  let snapshot = await f.ui().snapshot();
  expect(snapshot.items.find((item) => item.id === selected.id)?.read).toBe(
    true,
  );
  expect(snapshot.items.find((item) => item.id === otherProject.id)?.read).toBe(
    false,
  );
  expect(snapshot.items.find((item) => item.id === unbound.id)?.read).toBe(
    false,
  );
  await f.ui().context({
    clientId: "page",
    focused: false,
    visible: true,
    projectId: "b",
    sessionId,
  });
  expect(
    (await f.ui().snapshot()).items.find((item) => item.id === otherProject.id)
      ?.read,
  ).toBe(false);
  await f.ui().context({
    clientId: "page",
    focused: true,
    visible: false,
    projectId: "b",
    sessionId,
  });
  expect(
    (await f.ui().snapshot()).items.find((item) => item.id === otherProject.id)
      ?.read,
  ).toBe(false);
  await f
    .ui()
    .context({ clientId: "page", focused: true, visible: true, sessionId });
  snapshot = await f.ui().snapshot();
  expect(snapshot.items.find((item) => item.id === unbound.id)?.read).toBe(
    true,
  );
  expect(snapshot.items.find((item) => item.id === otherProject.id)?.read).toBe(
    false,
  );
});

test("ordinary approval and run directories drive reminders without main callbacks", async () => {
  const f = await fixture(),
    sessionId = "00000000-0000-4000-8000-000000000001";
  const approvalEvents = new Set<(value: unknown) => void>(),
    runEvents = new Set<(value: unknown) => void>();
  let pending: { id: string; title: string; sessionId: string }[] = [];
  function directory(
    owner: string,
    contract: { contract: string; apiVersion: number },
    permission: string,
    methods: NonNullable<
      import("@yomni/contracts/plugin").PluginService["methods"]
    >,
    event?: {
      name: string;
      permission?: string;
      listeners: Set<(value: unknown) => void>;
    },
  ): PluginSource {
    const permissions = [
      {
        id: permission,
        title: "Read activity",
        description: "Read activity",
        scope: "global" as const,
      },
    ];
    return {
      manifest: {
        id: owner,
        name: owner,
        version: "1",
        apiVersion: 1,
        main: "test",
        permissions: [
          ...new Set([
            permission,
            ...Object.values(methods).flatMap(
              (method) => method.requiredPermissions,
            ),
          ]),
        ],
        contributions: ["services", "permissions"],
        declarations: { provides: { permissions } },
        provides: { [`${owner}.catalog`]: contract },
      },
      load: async () => ({
        activate: async () => ({
          permissions,
          services: {
            [`${owner}.catalog`]: {
              ...contract,
              methods,
              ...(event
                ? {
                    events: {
                      [event.name]: {
                        requiredPermissions: [event.permission ?? permission],
                        subscribe: (emit: (value: unknown) => void) => {
                          event.listeners.add(emit);
                          return () => event.listeners.delete(emit);
                        },
                      },
                    },
                  }
                : {}),
            },
          },
        }),
      }),
    };
  }
  f.runtime.add(
    directory(
      "yomni.agent-tools",
      NOTIFICATION_REQUESTS,
      "yomni.agent-tools.read",
      {
        list: {
          requiredPermissions: ["yomni.notifications.read"],
          call: async () =>
            pending.map((item) => ({
              projectId: "project",
              sessionId,
              input: {
                title: item.title,
                body: item.title,
                key: `approval:${item.id}`,
                kind: "approval",
                pending: true,
                target: { type: "conversation", sessionId },
                request: { id: item.id, runId: "run" },
              },
            })),
        },
      },
      {
        name: "changed",
        permission: "yomni.notifications.read",
        listeners: approvalEvents,
      },
    ),
  );
  f.runtime.add(
    directory(
      "yomni.runs",
      RUN_EXECUTION_QUERY,
      "yomni.runs.read",
      {},
      { name: "event", listeners: runEvents },
    ),
  );
  f.runtime.add(
    directory(
      "yomni.conversation-workflow",
      CONVERSATION_WORKFLOW_QUERY,
      "yomni.conversation-workflow.read",
      {
        get: {
          requiredPermissions: ["yomni.conversation-workflow.read"],
          call: async () => ({
            id: sessionId,
            title: "Research",
            projectId: "project",
            messages: [{ role: "assistant", content: "Research result" }],
          }),
        },
      },
    ),
  );
  for (const id of [
    "yomni.agent-tools",
    "yomni.runs",
    "yomni.conversation-workflow",
  ])
    f.enabled.add(id);
  await f.runtime.reconcile(f.enabled);
  expect(
    f.runtime
      .list()
      .filter((row) => row.state === "error")
      .map((row) => row.error),
  ).toEqual([]);
  await expect.poll(() => approvalEvents.size).toBe(1);
  await expect.poll(() => runEvents.size).toBe(1);
  pending = [{ id: "approval", title: "Write the report", sessionId }];
  for (const emit of approvalEvents) emit(null);
  await expect
    .poll(
      async () =>
        (await f.ui().snapshot()).items.find(
          (item) => item.key === "approval:approval",
        )?.pending,
    )
    .toBe(true);
  expect(
    (await f.ui().snapshot()).items.find(
      (item) => item.key === "approval:approval",
    ),
  ).toMatchObject({
    projectId: "project",
    target: { type: "conversation", sessionId },
  });
  pending = [];
  for (const emit of approvalEvents) emit(null);
  await expect
    .poll(
      async () =>
        (await f.ui().snapshot()).items.find(
          (item) => item.key === "approval:approval",
        )?.pending,
    )
    .toBe(false);
  for (const emit of runEvents)
    emit({ type: "run.failed", sessionId, runId: "run" });
  await expect
    .poll(
      async () =>
        (await f.ui().snapshot()).items.find((item) => item.key === "run:run")
          ?.body,
    )
    .toBe("Research result");
  expect(
    (await f.ui().snapshot()).items.find((item) => item.key === "run:run")
      ?.title,
  ).toBe("Research");
});
