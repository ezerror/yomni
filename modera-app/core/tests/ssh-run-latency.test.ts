import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { RunExecutionService } from "../apps/desktop/src/main/services/run-execution-service";
import type { AgentEvent } from "@modera/contracts";
import { RunAgentResolver } from "../apps/desktop/src/main/services/run-agent-resolver";
import { ToolRegistry, ToolExecutor } from "@modera/agent-host";
import { installRemoteWorkspaceTransport } from "@modera/plugin-sdk/workspace-transport";

let connected = true;
let uninstall: () => void;
beforeEach(() => {
  connected = true;
  uninstall = installRemoteWorkspaceTransport({
    connected: () => connected,
    file: async () => {
      throw new Error("Unexpected remote read");
    },
    spawn: () => {
      throw new Error("Unexpected remote spawn");
    },
    pty: async () => {
      throw new Error("Unexpected remote terminal");
    },
  });
});
afterEach(() => uninstall());

function fixture(run: () => AsyncIterable<AgentEvent>, baseline: Promise<any>) {
  const published: any[] = [];
  const terminal = {
    complete: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  };
  const store = {
    appendToolTurn: vi.fn(async () => {}),
    updateRun: vi.fn(async () => {}),
    get: vi.fn(async () => ({})),
    updateRunDraft: vi.fn(async () => {}),
    saveToolExecution: vi.fn(async () => {}),
    saveContextCheckpoint: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
  };
  const begin = vi.fn((_context: any) => baseline);
  const registry = new ToolRegistry();
  // Project-scoped plugins must retain their context during ownership checks.
  registry.addAvailabilityFilter(
    (_tool, context) => context?.projectId === "p",
  );
  for (const [owner, names, permission] of [
    ["example.files", ["filesystem_read"], "pal.fs.read"],
    [
      "example.search",
      ["grep_search", "glob_files", "research_project"],
      "pal.process.spawn",
    ],
    [
      "example.shell",
      [
        "terminal_execute",
        "terminal_read",
        "terminal_list",
        "terminal_wait",
        "terminal_focus",
        "terminal_session",
        "terminal_send",
      ],
      "pal.process.spawn",
    ],
  ] as const)
    for (const id of names)
      registry.register(owner, {
        definition: {
          id,
          title: id,
          description: id,
          inputSchema: {},
          requiredPermissions: [permission],
          ...(owner === "example.shell"
            ? { workspaceEffects: "input" as const }
            : {}),
          ...(owner === "example.search"
            ? { workspaceEffects: "none" as const }
            : {}),
          ...(owner !== "example.shell"
            ? { concurrency: "independent-read" as const }
            : {}),
        },
        ...(owner === "example.shell"
          ? {
              hasWorkspaceEffects: (input: unknown) =>
                !readCases.some(
                  ([name, expected]) =>
                    name.replace(/-/g, "_") === id &&
                    JSON.stringify(input) === JSON.stringify(expected),
                ),
            }
          : {}),
        execute: async () => ({}),
      });
  for (const id of ["web_search", "notify", "delegate"])
    registry.register("host-local", {
      definition: {
        id,
        title: id,
        description: id,
        inputSchema: {},
        requiredPermissions: [],
      },
      execute: async () => ({}),
    });
  const executor = new ToolExecutor(
    registry,
    async () => true,
    new Set(["pal.fs.read", "pal.process.spawn"]),
  );
  const resolver = new RunAgentResolver(
    undefined,
    () => ({ run }),
    vi.fn() as never,
    undefined,
    undefined,
    undefined,
    executor,
  );
  const service = new RunExecutionService(
    store as any,
    {
      publish: async (event) => {
        published.push(event);
      },
    },
    {
      resolve: async () => ({ run }),
      isReadOnlyTool: resolver.isReadOnlyTool.bind(resolver),
      requiresWorkspaceCapture:
        resolver.requiresWorkspaceCapture.bind(resolver),
    } as any,
    { steers: async () => [] },
    { enabled: false, enqueue: async () => {} } as any,
    terminal as any,
    { get: () => ({ acceptingInput: true }), deactivate() {} } as any,
    async () => {},
    async () => undefined,
    async () => {},
    false,
    begin,
  );
  const input = {
    projectId: "p",
    sessionId: "s",
    content: "hello",
    selection: { profileId: "profile", model: "m" },
  } as any;
  return {
    published,
    terminal,
    begin,
    execute: (path: string, controller = new AbortController()) =>
      service.execute(input, "run" as any, [], {} as any, controller, path),
  };
}
function deferred() {
  let resolve!: (value: any) => void;
  const promise = new Promise<any>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
it.each(["web_search", "notify", "delegate"])(
  "does not scan SSH for host or network tool %s even when connected",
  async (name) => {
    const executed = vi.fn();
    const f = fixture(
      async function* () {
        yield { type: "tool-started", call: { id: "local", name, input: {} } };
        executed();
        yield { type: "text-delta", text: "done" };
      },
      new Promise(() => {}),
    );
    await f.execute("ssh://test/project");
    expect(executed).toHaveBeenCalledOnce();
    expect(f.begin).not.toHaveBeenCalled();
    expect(f.terminal.complete).toHaveBeenCalledOnce();
  },
);
it("lets an offline remote tool report its error and the model continue without a baseline", async () => {
  connected = false;
  const f = fixture(
    async function* () {
      yield {
        type: "tool-started",
        call: { id: "remote", name: "write", input: {} },
      };
      yield {
        type: "tool-finished",
        message: {
          id: "result",
          role: "tool",
          toolCallId: "remote",
          content: '{"error":"SSH_DISCONNECTED"}',
          createdAt: "now",
        },
      };
      yield { type: "text-delta", text: "连接不可用，仍可继续聊天" };
    },
    new Promise(() => {}),
  );
  await f.execute("ssh://test/project");
  expect(f.begin).not.toHaveBeenCalled();
  expect(f.terminal.complete).toHaveBeenCalledOnce();
  expect(f.terminal.stop).not.toHaveBeenCalled();
});
it("completes a reply without a final remote scan when SSH drops after the baseline", async () => {
  const finish = vi.fn(() => new Promise(() => {}));
  const dispose = vi.fn();
  const f = fixture(async function* () {
    yield {
      type: "tool-started",
      call: { id: "remote", name: "write", input: {} },
    };
    connected = false;
    yield { type: "text-delta", text: "SSH disconnected" };
  }, Promise.resolve({ finish, dispose }));
  await f.execute("ssh://test/project");
  expect(f.begin).toHaveBeenCalledOnce();
  expect(finish).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledOnce();
  expect(f.terminal.complete).toHaveBeenCalledOnce();
});
it("captures before a later remote write when SSH recovers within the same reply", async () => {
  connected = false;
  const baseline = deferred();
  const order: string[] = [];
  const f = fixture(async function* () {
    yield {
      type: "tool-started",
      call: { id: "offline", name: "write", input: {} },
    };
    order.push("offline-error");
    connected = true;
    yield {
      type: "tool-started",
      call: { id: "online", name: "write", input: {} },
    };
    order.push("online-write");
  }, baseline.promise);
  const running = f.execute("ssh://test/project");
  await vi.waitFor(() => expect(f.begin).toHaveBeenCalledOnce());
  expect(order).toEqual(["offline-error"]);
  baseline.resolve({ finish: async () => [], dispose() {} });
  await running;
  expect(order).toEqual(["offline-error", "online-write"]);
});
const readCases = [
  ["terminal_execute", { command: "ls -la" }],
  ["terminal-execute", { command: "find . -maxdepth 2 -type d | head -20" }],
  ["terminal_execute", { command: "cd /tmp && sed -n '1,200p' file" }],
  ["terminal_read", {}],
  ["terminal_list", {}],
  ["terminal_wait", {}],
  ["terminal_focus", {}],
  ["terminal_session", { action: "read" }],
  ["terminal_session", { action: "list" }],
  ["terminal_session", { action: "logs" }],
  ["terminal_session", { action: "read_log" }],
  ["filesystem_read", { path: "." }],
  ["grep_search", {}],
  ["glob_files", {}],
  ["research_project", {}],
] as const;
it.each(readCases)(
  "real resolver lets %s complete without starting a stalled SSH snapshot",
  async (name, input) => {
    const executed = vi.fn();
    const f = fixture(
      async function* () {
        yield {
          type: "tool-started",
          call: { id: "call", name: String(name), input },
        };
        executed();
      },
      new Promise(() => {}),
    );
    await f.execute("ssh://test/project");
    expect(executed).toHaveBeenCalledOnce();
    expect(f.begin).not.toHaveBeenCalled();
    expect(f.terminal.complete).toHaveBeenCalledOnce();
  },
);
it.each([
  ["terminal_execute", { command: "ls && touch file" }],
  ["terminal_execute", { command: "find . -delete" }],
  ["terminal_send", { data: "rm file\n" }],
  ["terminal_session", { action: "stop" }],
])(
  "keeps a pre-execution capture for %s with possible side effects",
  async (name, input) => {
    const baseline = deferred();
    const executed = vi.fn();
    const f = fixture(async function* () {
      yield {
        type: "tool-started",
        call: { id: "call", name: String(name), input },
      };
      executed();
    }, baseline.promise);
    const running = f.execute("ssh://test/project");
    await vi.waitFor(() => expect(f.begin).toHaveBeenCalledOnce());
    expect(executed).not.toHaveBeenCalled();
    baseline.resolve({ finish: async () => [], dispose() {} });
    await running;
    expect(executed).toHaveBeenCalledOnce();
  },
);
it("streams and completes an SSH text reply without waiting for a remote baseline", async () => {
  const baseline = deferred();
  const dispose = vi.fn();
  const finish = vi.fn(async () => []);
  const f = fixture(async function* () {
    yield { type: "text-delta", text: "hello" };
  }, baseline.promise);
  await f.execute("ssh://test/project");
  expect(f.published.some((event) => event.type === "model.text.delta")).toBe(
    true,
  );
  expect(f.terminal.complete).toHaveBeenCalledTimes(1);
  expect(f.begin).not.toHaveBeenCalled();
  baseline.resolve({ dispose, finish });
  await Promise.resolve();
  await Promise.resolve();
  expect(dispose).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
});
it("runs repeated SSH directory reads without starting or waiting for a workspace scan", async () => {
  const read = vi.fn();
  const f = fixture(
    async function* () {
      for (const id of ["first", "second"]) {
        yield {
          type: "tool-started",
          call: { id, name: "filesystem_read", input: { path: "." } },
        };
        read();
      }
    },
    new Promise(() => {}),
  );
  await f.execute("ssh://test/project");
  expect(read).toHaveBeenCalledTimes(2);
  expect(f.begin).not.toHaveBeenCalled();
  expect(f.terminal.complete).toHaveBeenCalledOnce();
});
it("captures only once after reads and before the first write", async () => {
  const baseline = deferred();
  const order: string[] = [];
  const f = fixture(async function* () {
    yield {
      type: "tool-started",
      call: { id: "read", name: "filesystem_read", input: {} },
    };
    order.push("read");
    yield {
      type: "tool-started",
      call: { id: "write", name: "write", input: {} },
    };
    order.push("write");
    yield {
      type: "tool-started",
      call: { id: "write2", name: "write", input: {} },
    };
    order.push("write2");
  }, baseline.promise);
  const running = f.execute("ssh://test/project");
  await vi.waitFor(() => expect(f.begin).toHaveBeenCalledOnce());
  expect(order).toEqual(["read"]);
  baseline.resolve({ finish: async () => [], dispose() {} });
  await running;
  expect(order).toEqual(["read", "write", "write2"]);
  expect(f.begin).toHaveBeenCalledOnce();
});
it("holds SSH tool side effects until the baseline is captured while already streaming text", async () => {
  const baseline = deferred();
  const sideEffect = vi.fn();
  const finish = vi.fn(async () => []);
  const dispose = vi.fn();
  const f = fixture(async function* () {
    yield { type: "text-delta", text: "working" };
    yield {
      type: "tool-started",
      call: { id: "call", name: "write", input: {} },
    };
    sideEffect();
  }, baseline.promise);
  const running = f.execute("ssh://test/project");
  await vi.waitFor(() =>
    expect(f.published.some((event) => event.type === "tool.started")).toBe(
      true,
    ),
  );
  expect(sideEffect).not.toHaveBeenCalled();
  baseline.resolve({ finish, dispose });
  await running;
  expect(sideEffect).toHaveBeenCalledTimes(1);
  expect(finish).toHaveBeenCalledTimes(1);
  expect(dispose).toHaveBeenCalledTimes(1);
});
it("preserves eager local baseline capture", async () => {
  const baseline = deferred();
  const streamed = vi.fn();
  const f = fixture(async function* () {
    streamed();
    yield { type: "text-delta", text: "local" };
  }, baseline.promise);
  const running = f.execute("D:/project");
  await Promise.resolve();
  expect(streamed).not.toHaveBeenCalled();
  baseline.resolve({ finish: async () => [], dispose() {} });
  await running;
  expect(streamed).toHaveBeenCalledTimes(1);
});
