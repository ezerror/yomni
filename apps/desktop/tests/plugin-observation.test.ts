import { it, expect, vi } from "vitest";

import { AgentPluginRuntime as PluginRuntime } from "@yomni/agent-host";
import { ToolRegistry } from "@yomni/tool-runtime";
import type { PluginContributions, PluginPermission } from "@yomni/contracts";

const event = {
  projectId: "a",
  sessionId: "s",
  runId: "r",
  messages: [{ id: "u", role: "user", text: "evidence" }],
};
it("cancels deleted-source work without cancelling another session, and rejects already cancelled sources", async () => {
  const signals = new Map<string, AbortSignal>();
  const runtime = await setup(
    ["yomni.runs.observe"],
    async (observed, services) => {
      signals.set(observed.sessionId, services.signal);
      await new Promise<void>((resolve) =>
        services.signal.addEventListener("abort", () => resolve(), {
          once: true,
        }),
      );
    },
  );
  const deleted = new AbortController();
  const other = new AbortController();
  const first = runtime.observeRun(event, async () => "", deleted.signal);
  const second = runtime.observeRun(
    { ...event, sessionId: "other" },
    async () => "",
    other.signal,
  );
  deleted.abort();
  expect(await first).toBe("retry");
  expect(signals.get("s")?.aborted).toBe(true);
  expect(signals.get("other")?.aborted).toBe(false);
  expect(runtime.backgroundTasks()).toHaveLength(1);
  expect(
    await runtime.observeRun(
      { ...event, sessionId: "late" },
      async () => "",
      deleted.signal,
    ),
  ).toBe("retry");
  expect(signals.has("late")).toBe(false);
  other.abort();
  await second;
  await runtime.close();
});

async function setup(
  permissions: PluginPermission[],
  observer: PluginContributions["runCompleted"],
) {
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => "unused",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    [],
    (_owner, project) => !project || project === "a",
  );
  runtime.add({
    manifest: {
      declarations: {},
      id: "test.observer",
      name: "observer",
      version: "1.0.0",
      apiVersion: 1,
      main: "index.cjs",
      contributions: ["runCompleted"],
      permissions,
    },
    load: async () => ({ activate: async () => ({ runCompleted: observer! }) }),
  });
  await runtime.reconcile(new Set(["test.observer"]));
  return runtime;
}

it("requires observation permission and isolates project evidence", async () => {
  const observer = vi.fn(async () => {});
  const denied = await setup([], observer);
  expect(denied.list()[0]!.state).toBe("error");
  await denied.observeRun(event, async () => "");
  expect(observer).not.toHaveBeenCalled();
  await denied.close();
  const allowed = await setup(["yomni.runs.observe"], observer);
  await allowed.observeRun({ ...event, projectId: "b" }, async () => "");
  expect(observer).not.toHaveBeenCalled();
  await allowed.observeRun(event, async () => "");
  expect(observer).toHaveBeenCalledOnce();
  await allowed.close();
});

it("requires model permission and permits multiple requests during an observation", async () => {
  const generate = vi.fn(async () => "result");
  const denied = await setup(["yomni.runs.observe"], async (_event, services) => {
    await expect(services.generate("extract")).rejects.toThrow("unavailable");
  });
  await denied.observeRun(event, generate);
  expect(generate).not.toHaveBeenCalled();
  await denied.close();
  const allowed = await setup(
    ["yomni.runs.observe", "yomni.models.generate"],
    async (_event, services) => {
      expect(await services.generate("extract")).toBe("result");
      expect(await services.generate("again")).toBe("result");
    },
  );
  await allowed.observeRun(event, generate);
  expect(generate).toHaveBeenCalledTimes(2);
  expect(allowed.backgroundTasks()).toEqual([]);
  await allowed.close();
});

it("tracks background work and cancels it when the plugin is disabled", async () => {
  let signal!: AbortSignal;
  const runtime = await setup(
    ["yomni.runs.observe"],
    async (_event, services) => {
      signal = services.signal;
      await new Promise<void>((resolve) =>
        services.signal.addEventListener("abort", () => resolve(), {
          once: true,
        }),
      );
    },
  );
  const pending = runtime.observeRun(event, async () => "");
  expect(runtime.backgroundTasks()).toHaveLength(1);
  await runtime.reconcile(new Set());
  await pending;
  expect(signal.aborted).toBe(true);
  expect(runtime.backgroundTasks()).toEqual([]);
  await runtime.close();
});

it("routes explicit observations only to the requesting owner", async () => {
  const called: string[] = [];
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => "unused",
  );
  for (const id of ["test.first", "test.second"]) {
    runtime.add({
      manifest: {
        declarations: {},
        id,
        name: id,
        version: "1.0.0",
        apiVersion: 1,
        main: "index.cjs",
        contributions: ["runCompleted"],
        permissions: ["yomni.runs.observe"],
      },
      load: async () => ({
        activate: async () => ({
          runCompleted: async () => {
            called.push(id);
          },
        }),
      }),
    });
  }
  await runtime.reconcile(new Set(["test.first", "test.second"]));
  try {
    expect(
      await runtime.observeRun(
        { ...event, trigger: "manual" },
        async () => "",
        undefined,
        "test.first",
      ),
    ).toBe("done");
    expect(called).toEqual(["test.first"]);
  } finally {
    await runtime.close();
  }
});
