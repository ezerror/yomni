import { expect, test, vi } from "vitest";
import {
  schedulingExtension,
  type PluginSchedulingHostApi,
} from "../apps/desktop/src/main/plugins/scheduling-extension";
import type { RunId } from "@modera/contracts";

test("live snapshots require observation permission, bind owner and revoke retained handles", async () => {
  let enabled = true;
  const snapshot = vi.fn(async () => ({
    outcome: "running" as const,
    text: "draft",
    tools: [],
  }));
  const backend = {
    snapshot,
    inspect: vi.fn(),
    start: vi.fn(),
    capture: vi.fn(),
  };
  const controller = new AbortController();
  const extension = schedulingExtension(
    () => enabled,
    () => backend,
  );
  const entry = (permissions: string[]) => ({
    source: { manifest: { id: "owner", permissions } },
    controller,
  });
  expect(
    extension.context!(entry(["pal.runs.schedule"]) as never).scheduling
      ?.snapshot,
  ).toBeUndefined();
  const api = extension.context!(
    entry(["pal.runs.schedule", "pal.runs.observe"]) as never,
  ).scheduling!;
  const target = {
    projectId: "project",
    sessionId: "session",
    selection: {
      profileId: "profile",
      model: "model",
      reasoningEffort: "medium" as const,
    },
  };
  expect(await api.snapshot!(target, "run")).toMatchObject({ text: "draft" });
  expect(snapshot).toHaveBeenCalledWith("owner", target, "run");
  enabled = false;
  expect(() => api.snapshot!(target, "run")).toThrow();
  enabled = true;
  controller.abort();
  expect(() => api.snapshot!(target, "run")).toThrow();
});

test("task workspace lookup binds owner and is revoked with the plugin", async () => {
  const workspace = vi.fn(async () => ({
    kind: "git-worktree" as const,
    path: "D:/owned-task",
  }));
  const controller = new AbortController();
  const extension = schedulingExtension(
    () => true,
    () => ({ workspace, inspect: vi.fn(), start: vi.fn(), capture: vi.fn() }),
  );
  const api = extension.context!({
    source: { manifest: { id: "owner", permissions: ["pal.runs.schedule"] } },
    controller,
  } as never).scheduling!;
  const target = {
    projectId: "project",
    sessionId: "session",
    selection: {
      profileId: "profile",
      model: "model",
      reasoningEffort: "medium" as const,
    },
  };
  expect(await api.workspace!(target)).toEqual({
    kind: "git-worktree",
    path: "D:/owned-task",
  });
  expect(workspace).toHaveBeenCalledWith("owner", target);
  controller.abort();
  expect(() => api.workspace!(target)).toThrow();
});

test("plugins activated before the run host is initialized retain lazy role capabilities", async () => {
  let host: PluginSchedulingHostApi | undefined;
  const controller = new AbortController();
  const extension = schedulingExtension(
    () => true,
    () => host,
  );
  const api = extension.context!({
    source: { manifest: { id: "board", permissions: ["pal.runs.schedule"] } },
    controller,
  } as never).scheduling!;
  const target = {
    projectId: "project",
    sessionId: "session",
    selection: {
      profileId: "profile",
      model: "model",
      reasoningEffort: "medium" as const,
    },
  };
  const role = { id: "worker", name: "Worker", prompt: "Implement" };
  expect(() => api.startRole!(target, role, "Task", controller.signal)).toThrow(
    "Run host unavailable",
  );
  const startRole = vi.fn(async () => ({ runId: "run" as RunId }));
  host = {
    startRole,
    stop: vi.fn(async () => {}),
    result: vi.fn(async () => ({ outcome: "completed", text: "report" })),
    start: vi.fn(),
    capture: vi.fn(),
    inspect: vi.fn(),
  } as PluginSchedulingHostApi;
  const options = { workflowTools: ["ask_user_question", "workflow_report"] };
  expect(
    await api.startRole!(target, role, "Task", controller.signal, options),
  ).toEqual({ runId: "run" });
  await api.stop!(target, "run");
  expect(await api.result!(target, "run")).toEqual({
    outcome: "completed",
    text: "report",
  });
  expect(startRole).toHaveBeenCalledWith(
    "board",
    target,
    role,
    "Task",
    expect.any(AbortSignal),
    options,
  );
});

test("project-only scheduling can authorize independent execution but cannot enter disabled projects", async () => {
  let enabled = true;
  const backend = {
    target: vi.fn(
      async (projectId, sessionId, selection, authorizationProjectId) => ({
        projectId,
        sessionId,
        selection,
        authorizationProjectId,
      }),
    ),
    start: vi.fn(async () => ({ runId: "run" as RunId })),
    capture: vi.fn(),
    inspect: vi.fn(async () => ({
      busy: false,
      outcome: "completed" as const,
    })),
    prepare: vi.fn(async (target) => target),
    startRole: vi.fn(async () => ({ runId: "role-run" as RunId })),
    stop: vi.fn(async () => {}),
    result: vi.fn(async () => ({
      outcome: "completed" as const,
      text: "final",
    })),
  } satisfies PluginSchedulingHostApi;
  const extension = schedulingExtension(
    (_owner, project) => enabled && project === "default",
    () => backend,
  );
  const entry = {
    source: {
      manifest: { id: "example.schedule", permissions: ["pal.runs.schedule"] },
    },
    controller: new AbortController(),
  };
  const api = extension.context!(entry as never).scheduling!;
  const selection = {
    profileId: "profile",
    model: "model",
    reasoningEffort: "medium" as const,
  };
  const target = await api.target!("independent", "", selection, "default");
  expect(target.authorizationProjectId).toBe("default");
  await api.prepare!(target, "Task", true, {
    taskId: "task",
    workbenchId: "workbench",
    owner: "forged-owner",
    conversationMode: "native",
  });
  expect(backend.prepare).toHaveBeenCalledWith(target, "Task", true, {
    taskId: "task",
    workbenchId: "workbench",
    owner: "example.schedule",
    conversationMode: "native",
  });
  expect(() =>
    api.prepare!(target, "Task", true, {
      taskId: "task",
      workbenchId: "workbench",
      conversationMode: "forged",
    } as never),
  ).toThrow("conversation mode");
  expect(() =>
    api.prepare!(target, "Task", true, {
      taskId: "task",
      workbenchId: "workbench",
      workspace: { kind: "git-worktree", path: "forged" },
    } as never),
  ).toThrow("cannot supply a workspace path");
  await api.start(target, "Task", new AbortController().signal);
  expect(backend.start).toHaveBeenCalledOnce();
  const role = { id: "worker", name: "Worker", prompt: "Implement" };
  const controller = new AbortController();
  await api.startRole!(target, role, "Task", controller.signal);
  const call = backend.startRole.mock.calls[0] as unknown as [
    string,
    typeof target,
    typeof role,
    string,
    AbortSignal,
  ];
  expect(call.slice(0, 4)).toEqual(["example.schedule", target, role, "Task"]);
  controller.abort();
  expect(call[4].aborted).toBe(true);
  await api.inspect(target, "role-run");
  expect(backend.inspect).toHaveBeenCalledWith(
    target,
    "role-run",
    "example.schedule",
  );
  await api.stop!(target, "role-run");
  expect(backend.stop).toHaveBeenCalledWith(
    "example.schedule",
    target,
    "role-run",
  );
  expect(await api.result!(target, "role-run")).toEqual({
    outcome: "completed",
    text: "final",
  });
  expect(backend.result).toHaveBeenCalledWith(
    "example.schedule",
    target,
    "role-run",
  );
  expect(() => api.target!("other-project", "", selection, "default")).toThrow(
    "尚未启用",
  );
  expect(() =>
    api.target!("independent", "", selection, "other-project"),
  ).toThrow("尚未启用");
  expect(() =>
    api.start(
      { ...target, projectId: "other-project" },
      "Task",
      new AbortController().signal,
    ),
  ).toThrow("尚未启用");
  enabled = false;
  expect(() => api.inspect(target)).toThrow("尚未启用");
  expect(() => api.start(target, "Task", new AbortController().signal)).toThrow(
    "尚未启用",
  );
  expect(() =>
    api.startRole!(target, role, "Task", new AbortController().signal),
  ).toThrow("尚未启用");
  expect(() => api.stop!(target, "role-run")).toThrow("尚未启用");
  expect(() => api.result!(target, "role-run")).toThrow("尚未启用");
});
