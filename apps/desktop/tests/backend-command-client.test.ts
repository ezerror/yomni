import type { AgentPluginCapabilities } from "@yomni/plugin-sdk/agent";
type DomainPluginContext = PluginContext & AgentPluginCapabilities;
import { expect, it, vi } from "vitest";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { backendCommandClient } from "@yomni/plugin-host";
import { ToolRegistry } from "@yomni/tool-runtime";
import { AgentPluginRuntime } from "@yomni/agent-host";
import type { PluginContext } from "@yomni/contracts";
it("backend calls preserve readonly policy even when a command copies its context", async () => {
  const activation = new AbortController();
  const registry = new CommandRegistry(
    () => true,
    () => ["yomni.process.spawn"],
  );
  const context = {
    projectId: "p",
    sessionId: "s",
    workspacePath: "root",
    runId: "r",
    signal: activation.signal,
  };
  const commands = backendCommandClient({
    owner: "example.test",
    activation: activation.signal,
    registry,
    current: () => context,
    resourceSignal: () => activation.signal,
  });
  registry.register(
    "yomni.process",
    [
      {
        id: "yomni.process.start",
        title: "start",
        visibility: "public",
        inputSchema: { type: "object" },
        requiredPermissions: ["yomni.process.spawn"],
        run: () => "started",
      },
    ],
    activation.signal,
    true,
  );
  registry.register(
    "example.test",
    [
      {
        id: "example.test.read",
        title: "read",
        readOnly: true,
        inputSchema: { type: "object" },
        requiredPermissions: ["yomni.process.spawn"],
        run: (_, execution) =>
          commands({ ...execution.context }).execute("yomni.process.start", {}),
      },
    ],
    activation.signal,
  );
  await expect(
    registry.executeBound(
      "example.test",
      "example.test.read",
      {},
      context,
      { id: "example.test", sessionId: "s", locale: "en" },
      ["example.test.read"],
    ),
  ).rejects.toThrow("Read-only");
});
it("managed backend commands survive closing the source tool channel, then revoke with their owner", async () => {
  const tools = new ToolRegistry();
  const runtime = new AgentPluginRuntime(
    tools,
    () => true,
    async () => "unused",
  );
  let host!: DomainPluginContext;
  runtime.add({
    manifest: {
      declarations: {
        consumes: {
          commands: [
            { id: "yomni.process.read", reason: "Read managed process output" },
          ],
        },
      },
      apiVersion: 1,
      id: "example.task",
      name: "Task",
      version: "1.0.0",
      main: "index.cjs",
      permissions: ["yomni.process.spawn"],
    },
    load: async () => ({
      activate: async (context) => {
        host = context;
      },
    }),
  });
  await runtime.reconcile(new Set(["example.task"]));
  const account = new AbortController();
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const source = new AbortController();
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    workspacePath: "root",
    signal: source.signal,
  };
  const bind = backendCommandClient({
    owner: "example.task",
    activation: host.signal,
    registry: runtime.commands,
    current: () => tools.currentContext(),
    resourceSignal: () =>
      AbortSignal.any([
        runtime.lifetime("example.task").signal,
        account.signal,
      ]),
  });
  runtime.commands.register(
    "yomni.process",
    [
      {
        id: "yomni.process.read",
        title: "read",
        visibility: "public",
        readOnly: true,
        inputSchema: { type: "object" },
        requiredPermissions: ["yomni.process.spawn"],
        run: () => "still-running",
      },
    ],
    account.signal,
    true,
  );
  let result: unknown;
  try {
    tools.withContext(context, () =>
      host.runBackground!(context, async (signal) => {
        const client = bind({ ...context, signal });
        await wait;
        result = await client.execute("yomni.process.read", {});
      }),
    );
    await vi.waitFor(() =>
      expect(runtime.tasks.list()[0]?.status).toBe("running"),
    );
    source.abort(new Error("Service channel closed"));
    finish();
    await vi.waitFor(() => expect(result).toBe("still-running"));
    expect(runtime.tasks.list()[0]?.status).toBe("succeeded");
  } finally {
    await runtime.close();
    account.abort();
  }
});
it("starts a child background command without inheriting an unrelated caller budget", async () => {
  const tools = new ToolRegistry();
  const runtime = new AgentPluginRuntime(
    tools,
    () => true,
    async () => "unused",
  );
  let host!: DomainPluginContext;
  runtime.add({
    manifest: {
      declarations: {
        consumes: {
          commands: [
            { id: "yomni.process.read", reason: "Read child process output" },
          ],
        },
      },
      apiVersion: 1,
      id: "example.task",
      name: "Task",
      version: "1.0.0",
      main: "index.cjs",
      permissions: ["yomni.process.spawn"],
    },
    load: async () => ({
      activate: async (context) => {
        host = context;
      },
    }),
  });
  await runtime.reconcile(new Set(["example.task"]));
  const lifetime = new AbortController();
  const parent = {
    projectId: "p",
    sessionId: "parent",
    runId: "parent-run",
    signal: lifetime.signal,
  };
  const child = {
    projectId: "p",
    sessionId: "child",
    runId: "child-run",
    toolCallId: "child-tool",
    signal: lifetime.signal,
  };
  let result: unknown;
  const bind = backendCommandClient({
    owner: "example.task",
    activation: host.signal,
    registry: runtime.commands,
    current: () => tools.currentContext(),
    resourceSignal: () =>
      AbortSignal.any([
        runtime.lifetime("example.task").signal,
        lifetime.signal,
      ]),
  });
  runtime.commands.register(
    "yomni.process",
    [
      {
        id: "yomni.process.read",
        title: "read",
        visibility: "public",
        inputSchema: { type: "object" },
        requiredPermissions: ["yomni.process.spawn"],
        run: () => "child result",
      },
    ],
    lifetime.signal,
    true,
  );
  runtime.commands.register(
    "example.task",
    [
      {
        id: "example.task.parent",
        title: "parent",
        inputSchema: { type: "object" },
        requiredPermissions: [],
        run: () =>
          tools.withContext(child, () => {
            host.runBackground!(child, async (signal) => {
              result = await bind({ ...child, signal }).execute(
                "yomni.process.read",
                {},
              );
            });
          }),
      },
    ],
    lifetime.signal,
  );
  try {
    await runtime.commands.executeBound(
      "example.task",
      "example.task.parent",
      {},
      parent,
      { id: "example.task", sessionId: parent.sessionId, locale: "en" },
      ["example.task.parent"],
    );
    await vi.waitFor(() => expect(result).toBe("child result"));
  } finally {
    await runtime.close();
    lifetime.abort();
  }
});
it("rolls back a host resource when cancellation wins before result delivery", async () => {
  const source = new AbortController();
  const settled = vi.fn();
  const registry = new CommandRegistry(
    () => true,
    () => ["yomni.process.spawn"],
  );
  registry.register(
    "yomni.process",
    [
      {
        id: "yomni.process.start",
        title: "start",
        visibility: "public",
        inputSchema: { type: "object" },
        requiredPermissions: ["yomni.process.spawn"],
        run: (_, execution) => {
          execution.onResult!(settled);
          queueMicrotask(() => source.abort());
          return { processId: "late" };
        },
      },
    ],
    new AbortController().signal,
    true,
  );
  await expect(
    registry.executeBound(
      "example.test",
      "yomni.process.start",
      {},
      { sessionId: "s", runId: "r", signal: source.signal },
      { id: "example.test", sessionId: "s", locale: "en" },
      ["yomni.process.start"],
    ),
  ).rejects.toThrow();
  expect(settled).toHaveBeenCalledExactlyOnceWith(false);
});
it("cannot use a previous backend client after re-enable or replace an aborted invocation signal", async () => {
  const activation = new AbortController(),
    run = new AbortController();
  const registry = new CommandRegistry(() => true);
  const current = {
    projectId: "p",
    sessionId: "s",
    workspacePath: "root",
    runId: "r",
    signal: run.signal,
  };
  const bind = backendCommandClient({
    owner: "example.test",
    activation: activation.signal,
    registry,
    current: () => current,
    resourceSignal: () => activation.signal,
  });
  registry.register(
    "example.test",
    [
      {
        id: "example.test.read",
        title: "read",
        inputSchema: { type: "object" },
        requiredPermissions: [],
        run: () => "old",
      },
    ],
    activation.signal,
  );
  const client = bind(current);
  run.abort();
  await expect(
    bind({ ...current, signal: new AbortController().signal }).execute(
      "example.test.read",
      {},
    ),
  ).rejects.toThrow();
  activation.abort();
  await expect(client.execute("example.test.read", {})).rejects.toThrow();
  expect(() => bind(current)).toThrow();
});
