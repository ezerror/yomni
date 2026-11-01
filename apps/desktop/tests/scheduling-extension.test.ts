import { expect, it, vi } from "vitest";
import type { PluginRuntimeEntry } from "@anypal/plugin-host";
import type { ScheduledRunHostApi } from "../src/main/services/scheduled-run-host";
import { schedulingExtension } from "../src/main/plugins/scheduling-extension";

const target = {
  projectId: "project",
  sessionId: "session",
  selection: {
    profileId: "profile",
    model: "model",
    reasoningEffort: "medium" as const,
  },
};
function harness(permissions = ["pal.runs.schedule"]) {
  const controller = new AbortController(),
    scope = new AbortController();
  const entry: PluginRuntimeEntry = {
    generation: 0,
    source: {
      manifest: {
        id: "example.schedule",
        name: "Schedule",
        apiVersion: 1,
        version: "1.0.0",
        main: "index.cjs",
        permissions,
      },
      load: async () => ({ activate: async () => ({}) }),
    },
    controller,
    disposers: [],
    calls: new Set(),
    state: "active",
  };
  const host = {
    prepare: vi.fn(async () => target),
    target: vi.fn(async () => target),
    inspect: vi.fn(async () => ({ busy: false, outcome: "completed" })),
    start: vi.fn(async () => ({ runId: "run" })),
    stop: vi.fn(async () => {}),
    result: vi.fn(async () => ({ outcome: "completed", text: "done" })),
    snapshot: vi.fn(async () => ({
      outcome: "completed",
      text: "done",
      tools: [],
    })),
  } as unknown as ScheduledRunHostApi;
  const available = vi.fn(() => true);
  const api = schedulingExtension(
    available,
    () => scope.signal,
    () => host,
  ).context!(entry).scheduling;
  return { api: api!, entry, controller, scope, host, available };
}
it("requires declared scheduling permission and binds the host-resolved owner", async () => {
  expect(harness([]).api).toBeUndefined();
  const { api, host } = harness();
  await api.prepare!(target, "Task", false, {
    taskId: "task",
    workbenchId: "board",
    owner: "forged",
  });
  expect(host.prepare).toHaveBeenCalledWith(target, "Task", false, {
    taskId: "task",
    workbenchId: "board",
    owner: "example.schedule",
  });
  await api.inspect(target, "run");
  expect(host.inspect).toHaveBeenCalledWith(target, "run", "example.schedule");
  await api.snapshot!(target, "run");
  await api.result!(target, "run");
  await api.stop!(target, "run");
  for (const operation of [host.snapshot, host.result, host.stop])
    expect(operation).toHaveBeenCalledWith("example.schedule", target, "run");
});
it("checks the actual project while independent tasks retain their authorization project", async () => {
  const { api, available, host } = harness();
  await api.target!("other", "", target.selection, "project");
  expect(available).toHaveBeenLastCalledWith("example.schedule", "other");
  await api.inspect({
    ...target,
    projectId: "independent",
    authorizationProjectId: "project",
  });
  expect(available).toHaveBeenLastCalledWith("example.schedule", "project");
  available.mockReturnValue(false);
  expect(() =>
    api.start(target, "Prompt", new AbortController().signal),
  ).toThrow("unavailable");
  expect(host.start).not.toHaveBeenCalled();
});
it("retains the original activation lifetime and combines run cancellation", async () => {
  const { api, entry, controller, scope, host } = harness();
  await api.start(target, "Prompt", new AbortController().signal);
  const signal = vi.mocked(host.start).mock.calls[0]![3];
  scope.abort();
  expect(signal.aborted).toBe(true);
  controller.abort();
  entry.controller = new AbortController();
  expect(() => api.inspect(target)).toThrow();
  expect(host.inspect).not.toHaveBeenCalled();
});

it("passes provider-independent executor references only with delegation permission", async () => {
  const options = {
    executor: { source: "other.provider.source", id: "worker" },
  };
  const denied = harness();
  expect(() =>
    denied.api.start(target, "Prompt", new AbortController().signal, options),
  ).toThrow("pal.runs.delegate");
  expect(denied.host.start).not.toHaveBeenCalled();

  const { api, host, scope } = harness([
    "pal.runs.schedule",
    "pal.runs.delegate",
  ]);
  await api.start(target, "Prompt", new AbortController().signal, options);
  expect(host.start).toHaveBeenCalledWith(
    "example.schedule",
    target,
    "Prompt",
    expect.any(AbortSignal),
    options,
  );
  const signal = vi.mocked(host.start).mock.calls[0]![3];
  scope.abort();
  expect(signal.aborted).toBe(true);
});
