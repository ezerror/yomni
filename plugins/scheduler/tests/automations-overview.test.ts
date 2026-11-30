import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { AutomationOverviewEntry } from "@yomni/contracts";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import { schedulerOverviewService } from "../src/automations-overview";
import { ScheduleStore, type ScheduledJob } from "../src/store";
import { schedulerUi } from "../src/ui";

const directories: string[] = [];
afterEach(async () => {
  for (const path of directories.splice(0))
    await rm(path, { recursive: true, force: true });
});

const nextAt = Date.parse("2026-12-01T10:00:00Z");
const startedAt = Date.parse("2026-12-01T09:00:00Z");
const finishedAt = Date.parse("2026-12-01T09:10:00Z");
const selection = {
  profileId: "fixture-profile",
  model: "fixture-model",
  reasoningEffort: "none" as const,
};

function message(id: string, projectId?: string, sessionId = ""): ScheduledJob {
  return {
    id,
    title: `Summary ${id}`,
    prompt: "Full private message",
    error: "Internal failure details",
    target: { ...(projectId ? { projectId } : {}), sessionId, selection },
    nextAt,
    status: "active",
    history: [],
    chatMessage: {
      owner: "fixture-composer",
      originalSessionId: sessionId,
      requestedAt: new Date(nextAt).toISOString(),
    },
  };
}

async function fixture(jobs: ScheduledJob[]) {
  const path = await mkdtemp(join(tmpdir(), "yomni-automations-overview-"));
  directories.push(path);
  const store = new ScheduleStore(join(path, "schedules.json"));
  await store.initialize();
  await store.update((state) => state.push(...jobs));
  const query = vi.fn(async () => [
    { id: "session", projectId: "different", title: "A different project" },
    { id: "session", projectId: "project", title: "Current conversation" },
    {
      id: "secret-session",
      projectId: "different",
      title: "Other user's title",
    },
  ]);
  const host = {
    pluginId: "yomni.scheduler",
    services: { workflowQuery: { call: query } },
  } as unknown as PluginContext;
  const service = schedulerOverviewService(host, store);
  const signal = new AbortController().signal;
  const context = (projectId?: string, sessionId?: string, allowed = true) =>
    ({
      projectId,
      sessionId,
      signal,
      caller: "overview-fixture",
      depth: 0,
      callerAuthority: {
        available: () => true,
        signal,
        readOnly: true,
        grantedPermissions: allowed ? ["yomni.scheduler.automations.read"] : [],
      },
    }) as unknown as ServiceCallContext;
  const list = (scope: ServiceCallContext, input: unknown = {}) =>
    service.methods.list!.call(input, scope) as Promise<
      readonly AutomationOverviewEntry[]
    >;
  return { context, list, query, service, store, signal };
}

it("returns only scoped scheduled chat summaries and points to the owning workbench row", async () => {
  const legacy = message("old-task", "project", "session");
  delete legacy.chatMessage;
  const f = await fixture([
    message("current", "project", "session"),
    message("new", "project"),
    message("independent"),
    message("different", "different", "secret-session"),
    legacy,
  ]);
  const before = await f.store.list();
  const listed = await f.list(f.context("project"));
  expect(listed).toEqual([
    {
      id: "current",
      title: "Summary current",
      projectId: "project",
      trigger: { kind: "schedule" },
      target: {
        kind: "conversation",
        sessionId: "session",
        title: "Current conversation",
      },
      next: { kind: "scheduled", at: new Date(nextAt).toISOString() },
      state: "active",
      manage: {
        owner: "yomni.scheduler",
        workbenchId: "yomni.scheduler.workbench",
        resource: "current",
      },
    },
    {
      id: "new",
      title: "Summary new",
      projectId: "project",
      trigger: { kind: "schedule" },
      target: { kind: "new-conversation" },
      next: { kind: "scheduled", at: new Date(nextAt).toISOString() },
      state: "active",
      manage: {
        owner: "yomni.scheduler",
        workbenchId: "yomni.scheduler.workbench",
        resource: "new",
      },
    },
  ]);
  expect(f.query).toHaveBeenCalledOnce();
  expect(f.query).toHaveBeenCalledWith(
    "catalog",
    { args: [] },
    { projectId: "project", signal: f.signal },
  );
  expect((await f.list(f.context())).map(({ id }) => id)).toEqual([
    "independent",
  ]);
  expect(
    (await f.list(f.context("project", "session"))).map(({ id }) => id),
  ).toEqual(["current"]);
  expect(await f.list(f.context("project", "secret-session"))).toEqual([]);
  expect(await f.store.list()).toEqual(before);

  const renderer = schedulerUi(f.store, vi.fn())[0]!;
  const view = await renderer.render(
    {
      id: renderer.id,
      locale: "en",
      sessionId: "",
      resource: listed[0]!.manage.resource,
    },
    {
      projectId: "project",
      sessionId: "",
      signal: f.signal,
      runId: "fixture",
    },
  );
  expect(renderer.id).toBe(listed[0]!.manage.workbenchId);
  expect(view.data).toMatchObject({ selectedJobId: "current" });
});

it("shows persisted terminal results and no next occurrence for paused, completed or uncertain jobs", async () => {
  const job = (
    id: string,
    state: ScheduledJob["status"],
    outcome: string,
    uncertain = false,
  ): ScheduledJob => ({
    ...message(id),
    status: state,
    uncertain,
    history: [
      { at: startedAt, outcome: "started", runId: "private-run" },
      { at: finishedAt, finishedAt, outcome },
      { at: finishedAt + 1, outcome: "Recovery acknowledged" },
    ],
  });
  const f = await fixture([
    job("complete", "completed", "completed"),
    job("paused", "paused", "cancelled"),
    job("dispatch-failed", "error", "dispatch failed"),
    job("interrupted", "error", "interrupted"),
    job("uncertain", "paused", "started", true),
  ]);
  const rows = await f.list(f.context());
  expect(
    rows.map(({ state, latest, next }) => [state, latest?.status, next.kind]),
  ).toEqual([
    ["completed", "succeeded", "none"],
    ["paused", "cancelled", "none"],
    ["unavailable", "failed", "none"],
    ["unavailable", "interrupted", "none"],
    ["unavailable", "needs-review", "none"],
  ]);
  expect(rows[0]?.latest?.at).toBe(new Date(finishedAt).toISOString());
  expect(JSON.stringify(rows)).not.toMatch(
    /private-run|Internal failure|Full private message/,
  );
});

it("authorizes the dedicated read capability and never accepts a project override in the payload", async () => {
  const f = await fixture([message("current", "project", "session")]);
  expect(Object.keys(f.service.methods)).toEqual(["list"]);
  await expect(f.list(f.context("project", undefined, false))).rejects.toThrow(
    "not authorized",
  );
  await expect(
    f.list(f.context("project"), { projectId: "different" }),
  ).rejects.toThrow("empty object");
  expect(f.query).not.toHaveBeenCalled();
  f.query.mockRejectedValueOnce(
    new Error("Optional workflow catalog unavailable"),
  );
  expect((await f.list(f.context("project")))[0]?.target).toEqual({
    kind: "conversation",
    sessionId: "session",
  });
});
