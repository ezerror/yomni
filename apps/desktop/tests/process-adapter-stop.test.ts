import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const hooks = vi.hoisted(() => ({
  spawn: vi.fn(),
  pty: vi.fn(),
  remotePty: vi.fn(),
}));
vi.mock("node-pty", () => ({ spawn: hooks.pty }));
vi.mock("@yomni/plugin-sdk/workspace-process", () => ({
  spawn: hooks.spawn,
  isRemoteProcess: (child: { yomniRemote?: boolean }) => !!child.yomniRemote,
}));
vi.mock("@yomni/plugin-sdk/workspace-transport", () => ({
  remoteTransport: () => ({ pty: hooks.remotePty }),
}));
import {
  startNativeProcess as startProcess,
  stopProcessTree,
} from "../src/main/processes/process-adapter";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const setPlatform = (value: string) =>
  Object.defineProperty(process, "platform", { ...platform, value });
beforeEach(() => {
  setPlatform("win32");
  vi.useFakeTimers();
  hooks.spawn.mockReset();
  hooks.pty.mockReset();
  hooks.remotePty.mockReset();
  vi.spyOn(process, "kill").mockReturnValue(true);
});
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function fixture() {
  const data = vi.fn();
  const exit = vi.fn();
  const raw = {
    pid: 42123,
    cols: 80,
    rows: 24,
    kill: vi.fn(),
    clear: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    onData: vi.fn((listener: (value: string) => void) => {
      data.mockImplementation(listener);
      return { dispose: vi.fn() };
    }),
    onExit: vi.fn((listener: (value: { exitCode: number }) => void) => {
      exit.mockImplementation(listener);
      return { dispose: vi.fn() };
    }),
  };
  const killer = Object.assign(new EventEmitter(), { kill: vi.fn() });
  hooks.pty.mockReturnValue(raw);
  hooks.remotePty.mockResolvedValue(raw);
  hooks.spawn.mockReturnValue(killer);
  const events = { output: vi.fn(), exit: vi.fn() };
  const start = (cwd = "D:/fixture", waitForSize = false) =>
    startProcess(
      { mode: "pty", executable: "shell", cwd, waitForSize },
      events,
    );
  return { raw, killer, data, exit, events, start };
}

it("stops one owned Windows PTY tree once, and waits for its actual exit callback", async () => {
  const f = fixture();
  const handle = await f.start();
  expect(hooks.pty).toHaveBeenCalledExactlyOnceWith(
    "shell",
    [],
    expect.objectContaining({ useConpty: true, useConptyDll: true }),
  );
  handle.stop();
  handle.stop();
  expect(hooks.spawn).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/taskkill\.exe$/),
    ["/PID", "42123", "/T", "/F"],
    { windowsHide: true, stdio: "ignore" },
  );
  expect(f.raw.kill).not.toHaveBeenCalled();
  expect(f.events.exit).not.toHaveBeenCalled();
  f.data("final output");
  expect(f.events.output).toHaveBeenCalledWith("pty", "final output");
  f.killer.emit("close", 0);
  f.exit({ exitCode: 7 });
  f.exit({ exitCode: 7 });
  expect(f.events.exit).toHaveBeenCalledExactlyOnceWith(7, undefined);
  expect(f.raw.onData.mock.results[0]!.value.dispose).toHaveBeenCalledOnce();
  expect(f.raw.onExit.mock.results[0]!.value.dispose).toHaveBeenCalledOnce();
  handle.stop();
  vi.advanceTimersByTime(2100);
  expect(hooks.spawn).toHaveBeenCalledOnce();
  expect(process.kill).not.toHaveBeenCalled();
});

it("does not target a Windows PTY whose exit was already observed", async () => {
  const f = fixture();
  const handle = await f.start();
  f.exit({ exitCode: 0 });
  handle.stop();
  handle.stop();
  expect(hooks.spawn).not.toHaveBeenCalled();
  expect(process.kill).not.toHaveBeenCalled();
  expect(f.raw.kill).not.toHaveBeenCalled();
});

it.each(["error", "timeout", "nonzero"])(
  "falls back from taskkill %s to the current shell PID without invoking node-pty kill",
  async (trigger) => {
    const f = fixture();
    const handle = await f.start();
    handle.stop();
    if (trigger === "error") f.killer.emit("error", new Error("Spawn failed"));
    else if (trigger === "nonzero") f.killer.emit("close", 128);
    else vi.advanceTimersByTime(2000);
    if (trigger === "timeout")
      f.killer.emit("error", new Error("Late failure"));
    vi.advanceTimersByTime(2100);
    expect(process.kill).toHaveBeenCalledExactlyOnceWith(42123);
    expect(f.raw.kill).not.toHaveBeenCalled();
    expect(f.events.exit).not.toHaveBeenCalled();
    f.exit({ exitCode: 1 });
    expect(f.events.exit).toHaveBeenCalledExactlyOnceWith(1, undefined);
  },
);

it.each(["error", "timeout", "nonzero"])(
  "does not apply the taskkill %s fallback after that PTY has exited",
  async (trigger) => {
    const f = fixture();
    const handle = await f.start();
    handle.stop();
    f.exit({ exitCode: 0 });
    if (trigger === "error") f.killer.emit("error", new Error("Spawn failed"));
    else if (trigger === "nonzero") f.killer.emit("close", 128);
    else vi.advanceTimersByTime(2000);
    expect(process.kill).not.toHaveBeenCalled();
    expect(f.raw.kill).not.toHaveBeenCalled();
  },
);

it.each(["posix", "remote"])(
  "preserves the %s PTY stop API without a local Windows tree operation",
  async (kind) => {
    const f = fixture();
    if (kind === "posix") setPlatform("linux");
    const handle = await f.start(
      kind === "remote" ? "ssh://fixture/work" : "/work",
    );
    handle.stop();
    handle.stop();
    expect(f.raw.kill).toHaveBeenCalledOnce();
    expect(hooks.spawn).not.toHaveBeenCalled();
    expect(process.kill).not.toHaveBeenCalled();
    if (kind === "remote") {
      expect(hooks.remotePty).toHaveBeenCalledOnce();
      expect(hooks.pty).not.toHaveBeenCalled();
    } else {
      expect(hooks.pty).toHaveBeenCalledExactlyOnceWith(
        "shell",
        [],
        expect.objectContaining({ useConptyDll: false }),
      );
    }
  },
);

it("preserves pipe tree fallback and remote child stop", () => {
  const f = fixture();
  const local = { pid: 42124, kill: vi.fn() };
  stopProcessTree(local as never);
  expect(hooks.spawn.mock.calls[0]![1]).toEqual(["/PID", "42124", "/T", "/F"]);
  f.killer.emit("error", new Error("Spawn failed"));
  expect(local.kill).toHaveBeenCalledOnce();
  const remote = { pid: 42125, yomniRemote: true, kill: vi.fn() };
  stopProcessTree(remote as never);
  expect(remote.kill).toHaveBeenCalledOnce();
  expect(hooks.spawn).toHaveBeenCalledOnce();
});

it.each(["resize", "input", "timeout", "exit"] as const)(
  "releases the first visible shell prompt on %s without a late DA1 reply",
  async (action) => {
    const f = fixture();
    const handle = await f.start("D:/fixture", true);
    f.data("\x1b[c");
    expect(f.raw.write).not.toHaveBeenCalled();
    if (action === "resize") {
      handle.resize(152, 41);
      expect(f.raw.resize).toHaveBeenCalledBefore(f.raw.write);
    } else if (action === "input") handle.write("x");
    else if (action === "exit") f.exit({ exitCode: 0 });
    vi.advanceTimersByTime(1550);
    const writes = f.raw.write.mock.calls.map(([text]) => text);
    expect(writes).toEqual(
      action === "exit"
        ? []
        : action === "input"
          ? ["\x1b[?1;2c", "x"]
          : ["\x1b[?1;2c"],
    );
  },
);

it.each(["coalesced", "fragmented", "exit"] as const)(
  "keeps startup modes in order when a ConPTY query is %s and the view has not measured yet",
  async (variant) => {
    const f = fixture();
    const handle = await f.start("D:/fixture", true);
    const modes = "\x1b[?1004h\x1b[?9001h";
    if (variant === "coalesced") f.data("\x1b[1t\x1b[c" + modes);
    else {
      f.data("\x1b[1t\x1b[");
      f.data("c" + modes.slice(0, 4));
      f.data(modes.slice(4));
    }
    expect(f.raw.write).not.toHaveBeenCalled();
    if (variant === "exit") f.exit({ exitCode: 0 });
    else handle.resize(141, 43);
    vi.runAllTimers();
    expect(f.raw.write).toHaveBeenCalledTimes(variant === "exit" ? 0 : 1);
    expect(f.events.output.mock.calls.map((entry) => entry[1]).join("")).toBe(
      "\x1b[1t" + modes,
    );
  },
);

it("clears native ConPTY state only while the shell is live", async () => {
  const f = fixture();
  const handle = await f.start();
  handle.clearScrollback?.(0);
  f.exit({ exitCode: 0 });
  handle.clearScrollback?.(0);
  expect(f.raw.clear).toHaveBeenCalledOnce();
});

it("answers one fragmented ConPTY startup query, preserving visibility, text and later queries", async () => {
  const f = fixture();
  await f.start();
  for (const value of ["\x1b", "[1", "t\x1b[2t\x1b[", "cfirst\x1b[c", "last"])
    f.data(value);
  expect(f.raw.write).toHaveBeenCalledExactlyOnceWith("\x1b[?1;2c");
  expect(f.events.output.mock.calls.map((entry) => entry[1]).join("")).toBe(
    "\x1b[1t\x1b[2tfirst\x1b[clast",
  );
});

it.each(["posix", "remote", "winpty", "late", "cpr", "failed-write"])(
  "forwards %s output without swallowing a terminal query",
  async (variant) => {
    const f = fixture();
    if (variant === "posix") setPlatform("linux");
    if (variant === "winpty")
      Object.assign(f.raw, { _agent: { _useConpty: false } });
    if (variant === "failed-write")
      f.raw.write.mockImplementation(() => {
        throw new Error("closed");
      });
    await f.start(variant === "remote" ? "ssh://fixture/path" : "D:/fixture");
    if (variant === "late") vi.advanceTimersByTime(5500);
    const bytes = (variant === "cpr" ? "\x1b[6n" : "") + "\x1b[c";
    f.data(bytes);
    expect(f.events.output).toHaveBeenCalledExactlyOnceWith("pty", bytes);
    expect(f.raw.write).toHaveBeenCalledTimes(
      variant === "failed-write" ? 1 : 0,
    );
  },
);

it.each(["exit", "timeout"])(
  "flushes an incomplete startup prefix on %s",
  async (variant) => {
    const f = fixture();
    await f.start();
    f.data("\x1b[");
    expect(f.events.output).not.toHaveBeenCalled();
    if (variant === "timeout") vi.advanceTimersByTime(5500);
    else f.exit({ exitCode: 0 });
    expect(f.events.output).toHaveBeenCalledExactlyOnceWith("pty", "\x1b[");
    f.exit({ exitCode: 0 });
    vi.runAllTimers();
    expect(f.events.output).toHaveBeenCalledOnce();
    expect(f.events.exit).toHaveBeenCalledOnce();
  },
);

it("drains a paused tail on stop and rejects late control and output", async () => {
  const f = fixture();
  const handle = await f.start();
  handle.setOutputPaused!(true);
  handle.stop();
  expect(f.raw.resume).toHaveBeenCalledOnce();
  f.data("last");
  handle.resize(40, 10);
  expect(() => handle.write("late")).toThrow();
  f.exit({ exitCode: 7 });
  f.data("too late");
  expect(f.events.output).toHaveBeenCalledExactlyOnceWith("pty", "last");
  expect(f.raw.write).not.toHaveBeenCalled();
  expect(f.raw.resize).not.toHaveBeenCalled();
});

it("waits briefly for native exit after EOF without guessing success or re-targeting a PID", async () => {
  const f = fixture();
  const agent = { exitCode: undefined as number | undefined };
  Object.assign(f.raw, { _agent: agent });
  const handle = await f.start();
  f.exit({ exitCode: undefined });
  handle.stop();
  vi.advanceTimersByTime(20);
  expect(f.events.exit).not.toHaveBeenCalled();
  agent.exitCode = 0;
  vi.runAllTimers();
  expect(f.events.exit).toHaveBeenCalledExactlyOnceWith(0, undefined);
  expect(hooks.spawn).not.toHaveBeenCalled();
});

it("ends once with an unknown exit if the native status never arrives", async () => {
  const f = fixture();
  Object.assign(f.raw, { _agent: {} });
  await f.start();
  f.exit({ exitCode: undefined });
  f.exit({ exitCode: undefined });
  vi.advanceTimersByTime(1500);
  expect(f.events.exit).toHaveBeenCalledExactlyOnceWith(null, undefined);
});
