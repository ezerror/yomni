import type { AgentPluginCapabilities } from "@anypal/plugin-sdk/agent";
type DomainPluginContext = PluginContext & AgentPluginCapabilities;
import { expect, it, vi } from "vitest";
import { ToolRegistry } from "@anypal/tool-runtime";

import { AgentPluginRuntime as PluginRuntime } from "@anypal/agent-host";
import type { PluginContext } from "@anypal/contracts";
it("reports live managed tasks, removes settled tasks, and cancels on disable", async () => {
  let host!: DomainPluginContext;
  const changed = vi.fn();
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => "storage",
    changed,
  );
  runtime.add({
    manifest: {
      declarations: {},
      apiVersion: 1,
      id: "example.background",
      name: "Worker",
      version: "1",
      main: "index.cjs",
      permissions: [],
    },
    load: async () => ({
      activate: async (context) => {
        host = context;
      },
    }),
  });
  await runtime.reconcile(new Set(["example.background"]));
  let finish!: () => void;
  host.runBackground!(
    {
      sessionId: "chat-a",
      runId: "run-a",
      projectId: "project-a",
      label: "Build server",
    },
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(runtime.backgroundTasks()).toMatchObject([
    {
      sessionId: "chat-a",
      projectId: "project-a",
      label: "Build server",
      stopping: false,
    },
  ]);
  finish();
  await vi.waitFor(() => expect(runtime.backgroundTasks()).toHaveLength(0));
  let aborted = false;
  host.runBackground!(
    { sessionId: "chat-b", runId: "run-b" },
    (signal) =>
      new Promise<void>((resolve) =>
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            resolve();
          },
          { once: true },
        ),
      ),
  );
  await Promise.resolve();
  await runtime.reconcile(new Set());
  await vi.waitFor(() => expect(runtime.backgroundTasks()).toHaveLength(0));
  expect(aborted).toBe(true);
  expect(runtime.backgroundFailures()).toEqual([]);
  expect(changed).toHaveBeenCalled();
});

it("reports unexpected background task failures without retaining completed tasks", async () => {
  let host!: DomainPluginContext;
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const runtime = new PluginRuntime(
      new ToolRegistry(),
      () => true,
      async () => "storage",
    );
    runtime.add({
      manifest: {
        declarations: {},
        apiVersion: 1,
        id: "example.failed-background",
        name: "Worker",
        version: "1",
        main: "index.cjs",
        permissions: [],
      },
      load: async () => ({
        activate: async (context) => {
          host = context;
        },
      }),
    });
    await runtime.reconcile(new Set(["example.failed-background"]));
    host.runBackground!({ sessionId: "chat-a", runId: "run-a" }, async () => {
      throw new Error("worker failed");
    });
    await vi.waitFor(() => expect(runtime.backgroundTasks()).toHaveLength(0));
    expect(runtime.backgroundFailures()).toMatchObject([
      {
        owner: "example.failed-background",
        sessionId: "chat-a",
        label: "Worker",
        failedAt: expect.any(Number),
      },
    ]);
    expect(error).toHaveBeenCalledWith(
      "[TaskService]",
      expect.stringContaining("example.failed-background:"),
      expect.objectContaining({ message: "worker failed" }),
    );
    const failureId = runtime.backgroundFailures()[0]!.id;
    runtime.dismissBackgroundFailure(failureId);
    expect(runtime.backgroundFailures()).toEqual([]);
    host.runBackground!({ sessionId: "chat-b", runId: "run-b" }, async () => {
      throw new Error("second failure");
    });
    await vi.waitFor(() =>
      expect(runtime.backgroundFailures()).toHaveLength(1),
    );
    await runtime.remove("example.failed-background");
    expect(runtime.backgroundFailures()).toEqual([]);
    await runtime.close();
  } finally {
    error.mockRestore();
  }
});
