import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { RunExecutionService } from "../src/run-execution-service";
import type { AgentEvent } from "@yomni/contracts";
import { installRemoteWorkspaceTransport } from "@yomni/plugin-sdk/workspace-transport";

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
    closeInput: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
  };
  const begin = vi.fn((_context: any) => baseline);
  const prepareTools = vi.fn(async () => {});
  const service = new RunExecutionService(
    store as any,
    {
      publish: async (event) => {
        published.push(event);
      },
      notify: (event) => {
        published.push(event);
      },
    },
    {
      resolve: async () => ({ run }),
      prepareTools,
      closeTools: async () => {},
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
    prepareTools,
    store,
    execute: (path: string, controller = new AbortController()) =>
      service.execute(input, "run" as any, [], {} as any, controller, path),
  };
}

// The host registers a plugin change subscription once. Snapshot acquisition belongs
// to the provider and is not a deferred promise passed as the registration result.
function capture() {
  return { finish: vi.fn(async () => []), dispose: vi.fn() };
}
it("preserves a reply when the change summary provider fails", async () => {
  const changes = capture();
  changes.finish.mockRejectedValue(new Error("capture unavailable"));
  const f = fixture(async function* () {
    yield { type: "text-delta", text: "reply to keep" };
    yield { type: "completed" };
  }, Promise.resolve(changes));
  await f.execute("ssh://test/project");
  expect(changes.finish).toHaveBeenCalledOnce();
  expect(changes.dispose).toHaveBeenCalledOnce();
  expect(f.terminal.complete).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.objectContaining({ content: "reply to keep" }),
    }),
    expect.any(Function),
  );
  expect(f.terminal.stop).not.toHaveBeenCalled();
});

it("keeps the original failure when collecting changes also fails", async () => {
  const changes = capture();
  changes.finish.mockRejectedValue(new Error("capture unavailable"));
  const f = fixture(async function* () {
    yield { type: "text-delta", text: "partial" };
    throw new Error("original failure");
  }, Promise.resolve(changes));
  await f.execute("ssh://test/project");
  expect(f.terminal.stop).toHaveBeenCalledWith(
    expect.objectContaining({ status: "failed", error: "original failure" }),
  );
});
it("registers the change subscription before streaming a connected remote reply", async () => {
  const changes = capture();
  const streamed = vi.fn();
  const f = fixture(async function* () {
    streamed();
    yield { type: "text-delta", text: "remote reply" };
  }, Promise.resolve(changes));
  await f.execute("ssh://test/project");
  expect(f.begin).toHaveBeenCalledOnce();
  expect(f.begin.mock.invocationCallOrder[0]).toBeLessThan(
    streamed.mock.invocationCallOrder[0]!,
  );
  expect(changes.finish).toHaveBeenCalledOnce();
  expect(changes.dispose).toHaveBeenCalledOnce();
  expect(f.terminal.complete).toHaveBeenCalledOnce();
});
it("prepares the tool scope and change subscription while the running state is saved", async () => {
  const status = Promise.withResolvers<void>();
  const streamed = vi.fn();
  const f = fixture(async function* () {
    streamed();
    yield { type: "text-delta", text: "remote reply" };
  }, Promise.resolve(capture()));
  f.store.updateRun.mockReturnValueOnce(status.promise);
  const running = f.execute("ssh://test/project");
  try {
    await vi.waitFor(() => expect(f.prepareTools).toHaveBeenCalledOnce());
    expect(f.begin).toHaveBeenCalledOnce();
    expect(f.store.updateRun).toHaveBeenCalledOnce();
    expect(f.published).toEqual([]);
    expect(streamed).not.toHaveBeenCalled();
  } finally {
    status.resolve();
    await running;
  }
  expect(streamed).toHaveBeenCalledOnce();
  expect(f.store.get).toHaveBeenCalledOnce();
  expect(f.published[0].type).toBe("run.started");
});
it("allows an offline SSH reply without preparing a remote change subscription", async () => {
  connected = false;
  const streamed = vi.fn();
  const f = fixture(
    async function* () {
      streamed();
      yield { type: "text-delta", text: "offline reply" };
    },
    new Promise(() => {}),
  );
  await f.execute("ssh://test/project");
  expect(streamed).toHaveBeenCalledOnce();
  expect(f.begin).not.toHaveBeenCalled();
  expect(f.terminal.complete).toHaveBeenCalledOnce();
});
it("does not finish remote change collection after the connection drops", async () => {
  const changes = capture();
  const f = fixture(async function* () {
    connected = false;
    yield { type: "text-delta", text: "connection dropped" };
  }, Promise.resolve(changes));
  await f.execute("ssh://test/project");
  expect(changes.finish).not.toHaveBeenCalled();
  expect(changes.dispose).toHaveBeenCalledOnce();
  expect(f.terminal.complete).toHaveBeenCalledOnce();
});
it("settles already published plugin changes before committing the terminal message", async () => {
  let release!: (value: never[]) => void;
  const pending = new Promise<never[]>((resolve) => {
    release = resolve;
  });
  const changes = { finish: vi.fn(() => pending), dispose: vi.fn() };
  const f = fixture(async function* () {
    yield { type: "text-delta", text: "done" };
  }, Promise.resolve(changes));
  const running = f.execute("ssh://test/project");
  await vi.waitFor(() => expect(changes.finish).toHaveBeenCalledOnce());
  expect(f.terminal.complete).not.toHaveBeenCalled();
  release([]);
  await running;
  expect(f.terminal.complete).toHaveBeenCalledOnce();
  expect(changes.dispose).toHaveBeenCalledOnce();
});
it("disposes the subscription when model execution fails", async () => {
  const changes = capture();
  const f = fixture(async function* () {
    throw new Error("fixture model failure");
  }, Promise.resolve(changes));
  await f.execute("ssh://test/project");
  expect(f.terminal.stop).toHaveBeenCalledOnce();
  expect(f.terminal.complete).not.toHaveBeenCalled();
  expect(changes.dispose).toHaveBeenCalledOnce();
});

it("commits elapsed time when cancellation leaves only saved activity", async () => {
  const controller = new AbortController();
  const clock = vi.spyOn(performance, "now");
  clock.mockReturnValue(0);
  try {
    const f = fixture(async function* () {
      yield {
        type: "activity-message",
        id: "progress",
        kind: "commentary",
        text: "Starting the command",
        order: 0,
        done: true,
      };
      clock.mockReturnValue(7250);
      controller.abort(new DOMException("Stopped", "AbortError"));
      controller.signal.throwIfAborted();
    }, Promise.resolve(capture()));
    await f.execute("ssh://test/project", controller);
    expect(f.store.appendToolTurn).toHaveBeenCalledOnce();
    expect(f.terminal.stop).toHaveBeenCalledWith(expect.objectContaining({
      status: "cancelled",
      message: expect.objectContaining({
        id: "run-cancelled-run",
        content: "",
        outcome: "cancelled",
        metrics: expect.objectContaining({ durationMs: 7250 }),
      }),
    }));
  } finally {
    clock.mockRestore();
  }
});
