import { expect, test, vi } from "vitest";
import { schedulingExtension } from "../apps/desktop/src/main/plugins/scheduling-extension";
import type { PluginSchedulingApi } from "@modera/contracts";

test("project-only scheduling can authorize independent execution but cannot enter disabled projects", async () => {
  let enabled = true;
  const backend = {
    target: vi.fn(async (projectId, sessionId, selection, authorizationProjectId) => ({ projectId, sessionId, selection, authorizationProjectId })),
    start: vi.fn(async () => ({ runId: "run", sessionId: "session" })),
    inspect: vi.fn(async () => ({ busy: false, outcome: "completed" })),
    prepare: vi.fn(async target => target),
  } as unknown as PluginSchedulingApi;
  const extension = schedulingExtension((_owner, project) => enabled && project === "default", () => backend);
  const entry = { source: { manifest: { id: "scheduler", permissions: ["runs.schedule"] } }, controller: new AbortController() };
  const api = extension.context!(entry as never).scheduling!;
  const selection = { profileId: "profile", model: "model", reasoningEffort: "medium" as const };
  const target = await api.target!("independent", "", selection, "default");
  expect(target.authorizationProjectId).toBe("default");
  await api.prepare!(target, "Task", true, { taskId: "task", workbenchId: "workbench", owner: "forged-owner" });
  expect(backend.prepare).toHaveBeenCalledWith(target, "Task", true, { taskId: "task", workbenchId: "workbench", owner: "scheduler" });
  await api.start(target, "Task", new AbortController().signal);
  expect(backend.start).toHaveBeenCalledOnce();
  expect(() => api.target!("other-project", "", selection, "default")).toThrow("尚未启用");
  expect(() => api.target!("independent", "", selection, "other-project")).toThrow("尚未启用");
  expect(() => api.start({ ...target, projectId: "other-project" }, "Task", new AbortController().signal)).toThrow("尚未启用");
  enabled = false;
  expect(() => api.inspect(target)).toThrow("尚未启用");
  expect(() => api.start(target, "Task", new AbortController().signal)).toThrow("尚未启用");
});
