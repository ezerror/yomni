import { describe, expect, it, vi } from "vitest";
import { ToolRegistry } from "@anypal/tool-runtime";
import {
  AgentPluginRuntime,
  RunHookDeniedError,
  RunHookRegistry,
} from "@anypal/agent-host";
import { RunStartService } from "../src/run-start-service";
import { RunRegistry } from "../src/run-registry";
import { RunHookDeniedError as RunEntryDeniedError } from "../src/run-hook-denied-error";
import type { StartRunInput } from "@anypal/contracts";

const request = () => ({
  projectId: "project",
  sessionId: "session",
  runId: "run",
  content: "hello",
  queued: false,
  workspacePath: "C:/workspace",
  signal: new AbortController().signal,
});

describe("run hook registration", () => {
  it("binds an invoking context for plugin commands and removes hooks on deactivation", async () => {
    const tools = new ToolRegistry();
    const runtime = new AgentPluginRuntime(
      tools,
      () => true,
      async () => "storage",
    );
    const seen = vi.fn(async () => {
      expect(tools.currentContext()).toMatchObject({
        projectId: "project",
        sessionId: "session",
        runId: "run",
      });
    });
    runtime.add({
      manifest: {
        apiVersion: 1,
        id: "example.hooks",
        name: "Hooks",
        version: "1.0.0",
        main: "index.cjs",
        permissions: ["pal.runs.intercept"],
        contributions: ["runHooks"],
        declarations: {},
      },
      load: async () => ({
        activate: async () => ({
          runHooks: [{ id: "bound", beforePrompt: seen }],
        }),
      }),
    });
    try {
      await runtime.reconcile(new Set(["example.hooks"]));
      expect(runtime.list()[0]?.error).toBeUndefined();
      await runtime.runHooks.beforePrompt(request());
      expect(seen).toHaveBeenCalledOnce();
      await runtime.reconcile(new Set());
      await runtime.runHooks.beforePrompt(request());
      expect(seen).toHaveBeenCalledOnce();
    } finally {
      await runtime.close();
    }
  });

  it("orders prompt guards and stops after a denial", async () => {
    const registry = new RunHookRegistry();
    const events: string[] = [];
    registry.register(
      "later",
      [
        {
          id: "guard",
          order: 10,
          beforePrompt: async () => {
            events.push("later");
          },
        },
      ],
      new AbortController().signal,
      () => true,
    );
    registry.register(
      "first",
      [
        {
          id: "guard",
          order: 0,
          beforePrompt: async () => {
            events.push("first");
            return "blocked by policy";
          },
        },
      ],
      new AbortController().signal,
      () => true,
    );
    await expect(registry.beforePrompt(request())).rejects.toThrow(
      RunHookDeniedError,
    );
    expect(events).toEqual(["first"]);
  });

  it("removes a disabled registration and never fails a saved run for observer errors", async () => {
    const registry = new RunHookRegistry();
    const observed = vi.fn(async () => {
      throw new Error("observer failed");
    });
    const dispose = registry.register(
      "observer",
      [{ id: "events", runFinished: observed }],
      new AbortController().signal,
      () => true,
    );
    await expect(
      registry.runFinished({ ...request(), status: "completed" }),
    ).resolves.toBeUndefined();
    expect(observed).toHaveBeenCalledTimes(1);
    dispose();
    await registry.runFinished({ ...request(), status: "completed" });
    expect(observed).toHaveBeenCalledTimes(1);
  });
});

it("denies a message before beginRun or checkpoint creation", async () => {
  const registry = new RunHookRegistry();
  registry.register(
    "policy",
    [{ id: "deny", beforePrompt: async () => "blocked" }],
    new AbortController().signal,
    () => true,
  );
  const beginRun = vi.fn();
  const markStart = vi.fn();
  const service = new RunStartService(
    {
      get: async () => ({ projectId: "project" }),
      recoverToolExecution: async () => {},
      beginRun,
    } as never,
    {
      prepare: async () => ({ profile: { enabled: true }, attachments: [] }),
    } as never,
    {
      reconcileStart: async () => {},
      reconcileTerminal: async () => {},
      markStart,
      clearStart: vi.fn(),
    } as never,
    new RunRegistry(),
    { begin: vi.fn() } as never,
    async () => "C:/workspace",
    () => false,
    undefined,
    async (value) => {
      try {
        await registry.beforePrompt(value);
      } catch (error) {
        throw new RunEntryDeniedError((error as Error).message);
      }
    },
  );
  const input: StartRunInput = {
    projectId: "project",
    sessionId: "session" as never,
    content: "hello",
    selection: {
      profileId: "profile",
      model: "model",
      reasoningEffort: "none",
    },
  };
  await expect(service.prepare(input)).rejects.toThrow("blocked");
  expect(markStart).not.toHaveBeenCalled();
  expect(beginRun).not.toHaveBeenCalled();
});
