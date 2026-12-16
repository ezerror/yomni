import { processHost } from "./helpers/process-host.mjs";
import { beforeEach, expect, it, vi } from "vitest";

const spawned: FakePty[] = [];
class FakePty {
  cols = 100;
  rows = 30;
  writes: string[] = [];
  data?: (value: string) => void;
  exit?: (value: { exitCode: number; signal?: number }) => void;
  write(value: string) {
    this.writes.push(value);
  }
  resize(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
  }
  kill() {
    this.exit?.({ exitCode: 0 });
  }
  onData(listener: (value: string) => void) {
    this.data = listener;
    return { dispose() {} };
  }
  onExit(listener: (value: { exitCode: number; signal?: number }) => void) {
    this.exit = listener;
    return { dispose() {} };
  }
}
import { TerminalControl } from "../src/control";

beforeEach(() => spawned.splice(0));

it("reconnects without resolving a changed shell and keeps raw history separate from the screen", async () => {
  const lifetime = new AbortController();
  const context = {
    sessionId: "s", projectId: "p", runId: "r", workspacePath: process.cwd(), signal: lifetime.signal,
  };
  const executable = process.execPath;
  const read = vi.fn(async () => ({ values: { integratedShell: "/a/missing/changed/shell" } }));
  const execute = vi.fn(async (name, input) => {
    if (name === "yomni.process.retain") return { terminal: { retained: input.enabled } };
    if (name !== "yomni.process.reconnect") throw new Error("Unexpected fresh launch");
    return {
      processId: "detached", pid: 123, cwd: process.cwd(), baseCursor: 15,
      terminal: { retained: true, reconnected: true, cols: 113, rows: 38, executable },
    };
  });
  const clearScrollback = vi.fn();
  const raw = "old\x1b[32mgreen";
  const frame = { data: "visible", cols: 113, rows: 38, cursor: 20 };
  const close = vi.fn();
  const control = new TerminalControl({
    signal: lifetime.signal, config: { read }, command: () => ({ execute }),
    processPort: () => ({
      snapshot: () => ({ frame, raw, baseOffset: 15, nextCursor: 15 + raw.length, alive: true }),
      subscribe: () => () => {}, close, clearScrollback,
    }),
  } as never);
  try {
    const tabId = "b69623cb-f76e-442e-a398-624e32d00463";
    const info = await control.open({}, context, false, JSON.stringify({ tabId }), undefined, { tabId });
    expect(info).toMatchObject({ tabId, retained: true, pid: 123, shellPath: executable, cols: 113, rows: 38 });
    expect(read).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledExactlyOnceWith("yomni.process.reconnect", {
      terminalKey: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const port = control.port(tabId, context);
    expect(port.snapshot()).toMatchObject({ raw, baseOffset: 15, frame: { ...frame, data: "visible\x1b[" } });
    expect(control.read({ tabId }, context).text).toBe("oldgreen");
    control.scrollback({ tabId, clearThrough: 22 }, context);
    control.scrollback({ tabId, clearThrough: 22 }, context);
    expect(clearScrollback).toHaveBeenCalledExactlyOnceWith(22);
    expect(port.snapshot().frame).toBeUndefined();
    port.close?.({ viewOnly: true });
    const rebound = control.port(tabId, context);
    expect(rebound.snapshot().raw).toBe(raw);
    await control.retain(tabId, false, context);
    expect(control.list(context).terminals[0]?.retained).toBe(false);
    expect(close).not.toHaveBeenCalled();
    rebound.close?.({ viewOnly: true });
    expect(close).toHaveBeenCalledOnce();
  } finally {
    lifetime.abort();
  }
  expect(close).toHaveBeenCalledOnce();
});

function restartFixture(start?: (attempt: number, pty: FakePty) => void | Promise<void>) {
  const lifetime = new AbortController();
  const ptys: FakePty[] = [];
  const launchInputs: Array<{ executable: string; args: string[]; cwd: string; cols: number; rows: number }> = [];
  let configuredShell = process.execPath;
  const openPanel = vi.fn(async () => {});
  const control = new TerminalControl({
    ...processHost(() => lifetime.signal, async (input) => {
      launchInputs.push(input);
      const pty = new FakePty();
      ptys.push(pty);
      await start?.(ptys.length, pty);
      return pty;
    }),
    signal: lifetime.signal,
    config: { read: async () => ({ values: { integratedShell: configuredShell } }) },
    panels: { open: openPanel },
  } as never);
  return {
    control,
    context: {
      sessionId: "session", projectId: "project", runId: "run",
      workspacePath: process.cwd(), signal: lifetime.signal,
    },
    ptys,
    launchInputs,
    openPanel,
    configureShell: (shell: string) => { configuredShell = shell; },
    dispose: () => lifetime.abort(),
  };
}

it("keeps live observers through another panel's failure and emits one exit per shell", async () => {
  const f = restartFixture();
  try {
    const { tabId } = await f.control.open({}, f.context, false);
    const port = f.control.port(tabId, f.context);
    const invalid = () => { throw new Error("old panel"); };
    port.subscribe(invalid, invalid);
    const data = vi.fn(), exit = vi.fn();
    port.subscribe(data, exit);
    f.ptys[0]!.data?.("old");
    f.ptys[0]!.exit?.({ exitCode: 7 });
    f.ptys[0]!.data?.("stale");
    expect(port.snapshot()).toMatchObject({ raw: "old", exitCode: 7 });
    await f.control.restart({ tabId }, f.context);
    f.ptys[0]!.exit?.({ exitCode: 12 });
    f.ptys[1]!.data?.("new");
    f.ptys[1]!.exit?.({ exitCode: 0 });
    port.close!();
    port.close!();
    expect(data.mock.calls.map(([event]) => event.data)).toEqual(["old", "new"]);
    expect(exit.mock.calls.map(([event]) => event.exitCode)).toEqual([7, 0]);
  } finally {
    f.dispose();
  }
});

it("restarts an exited shell through the same binding with its original launch and monotonic output", async () => {
  const fixture = restartFixture();
  const { control, context, launchInputs, ptys, openPanel } = fixture;
  try {
    const { tabId } = await control.open({ cwd: "tests" }, context, false, "original-pane");
    const port = control.port(tabId, context);
    const originalProcessId = port.processId;
    const output = vi.fn();
    const exit = vi.fn();
    const unsubscribe = port.subscribe(output, exit);
    port.resize(79, 22);
    ptys[0]!.data?.("old shell output");
    const cursor = port.snapshot().nextCursor;
    control.scrollback({ tabId, clearThrough: cursor }, context);
    ptys[0]!.exit?.({ exitCode: 7 });
    expect(exit).toHaveBeenCalledExactlyOnceWith({ id: tabId, exitCode: 7 });
    fixture.configureShell("a-different-shell");

    const result = await control.restart({ tabId }, context);
    expect(result).toMatchObject({ tabId, alive: true, exitCode: null, restartable: true });
    expect(port.processId).not.toBe(originalProcessId);
    expect(launchInputs[1]).toEqual({ ...launchInputs[0], cols: 79, rows: 22 });
    expect(port.snapshot()).toMatchObject({ id: tabId, raw: "", baseOffset: cursor, nextCursor: cursor });
    expect(control.read({ tabId, cursor: 0 }, context).lostOutput).toBe(true);
    expect(control.scrollback({ tabId }, context).clearOffsets).toEqual([]);
    expect(openPanel).not.toHaveBeenCalled();
    expect(control.list(context).terminals).toHaveLength(1);

    ptys[0]!.data?.("stale shell output");
    ptys[0]!.exit?.({ exitCode: 8 });
    ptys[1]!.data?.("new shell output");
    expect(output).toHaveBeenCalledTimes(2);
    expect(output).toHaveBeenLastCalledWith({ id: tabId, data: "new shell output", offset: cursor });
    expect(exit).toHaveBeenCalledTimes(1);
    port.write("new shell input\r");
    expect(ptys[0]!.writes).toEqual([]);
    expect(ptys[1]!.writes).toEqual(["new shell input\r"]);
    await control.focus({ tabId }, context);
    expect(openPanel).toHaveBeenCalledWith("yomni.terminal.panel", "original-pane", context);
    unsubscribe();
  } finally {
    fixture.dispose();
  }
});

it("leaves the exited shell and its output available after restart startup fails", async () => {
  const fixture = restartFixture((attempt) => {
    if (attempt === 2) throw new Error("Could not launch replacement shell");
  });
  const { control, context, ptys } = fixture;
  try {
    const { tabId } = await control.open({}, context, false);
    await expect(control.restart({ tabId }, context)).rejects.toThrow("Only an exited shell");
    ptys[0]!.data?.("old shell output");
    ptys[0]!.exit?.({ exitCode: 3 });
    const port = control.port(tabId, context);
    const before = port.snapshot();
    await expect(control.restart({ tabId }, { ...context, sessionId: "other" }))
      .rejects.toThrow("Terminal tab unavailable");
    await expect(control.restart({ tabId }, context)).rejects.toThrow("Could not launch replacement shell");
    expect(port.snapshot()).toEqual(before);
    await expect(control.restart({ tabId }, context)).resolves.toMatchObject({ tabId, alive: true });
  } finally {
    fixture.dispose();
  }
});

it("discards a late replacement after its original pane is closed", async () => {
  let allowStart!: () => void;
  const starting = new Promise<void>((resolve) => { allowStart = resolve; });
  const fixture = restartFixture((attempt) => attempt === 2 ? starting : undefined);
  const { control, context, ptys } = fixture;
  try {
    const { tabId } = await control.open({}, context, false);
    ptys[0]!.exit?.({ exitCode: 0 });
    const port = control.port(tabId, context);
    const restart = expect(control.restart({ tabId }, context)).rejects.toThrow("Terminal tab unavailable");
    await vi.waitFor(() => expect(ptys).toHaveLength(2));
    const stop = vi.spyOn(ptys[1]!, "kill");
    await expect(control.restart({ tabId }, context)).rejects.toThrow("already restarting");
    port.close?.();
    allowStart();
    await restart;
    expect(stop).toHaveBeenCalledOnce();
    expect(control.list(context).terminals).toEqual([]);
  } finally {
    allowStart();
    fixture.dispose();
  }
});

it("never implicitly restarts an agent launch", async () => {
  const fixture = restartFixture();
  const { control, context, ptys } = fixture;
  try {
    const { tabId, restartable } = await control.open({}, context, false, "agent-pane", {
      name: "Agent", executable: process.execPath, args: [], cwd: context.workspacePath,
    });
    expect(restartable).toBe(false);
    expect(fixture.launchInputs[0]).not.toHaveProperty("terminalKey");
    expect(fixture.launchInputs[0]).not.toHaveProperty("waitForSize");
    await expect(control.retain(tabId, true, context)).rejects.toThrow();
    ptys[0]!.exit?.({ exitCode: 0 });
    await expect(control.restart({ tabId }, context)).rejects.toThrow("Only an exited shell");
    expect(ptys).toHaveLength(1);
  } finally {
    fixture.dispose();
  }
});

it("runs a saved command once in the new terminal after shell readiness and panel acceptance", async () => {
  const lifetime = new AbortController();
  const cancelled = new AbortController();
  const ptys: FakePty[] = [];
  const markers: string[] = [];
  let accept!: () => void;
  const accepted = new Promise<void>((resolve) => { accept = resolve; });
  const open = vi.fn(() => accepted);
  const host = {
    ...processHost(() => lifetime.signal, (input) => {
      const pty = new FakePty();
      ptys.push(pty);
      markers.push(input.args[2] ?? "");
      return pty;
    }),
    signal: lifetime.signal,
    storagePath: "",
    config: { read: async () => ({ values: { integratedShell: "cmd.exe" } }) },
    panels: { open },
  } as never;
  const context = {
    sessionId: "session",
    projectId: "project",
    runId: "run",
    workspacePath: process.cwd(),
    signal: lifetime.signal,
  };
  const command = {
    id: "saved", revision: 1, label: "Show message", projectOnly: false,
    command: "echo first\necho second", appendEnter: false,
  };
  const control = new TerminalControl(host);
  try {
    const origin = await control.open({}, context, false);
    const opened = control.runQuickCommand(origin.tabId, command, context);
    await vi.waitFor(() => expect(ptys[1]?.data).toBeDefined());
    const marker = markers[1]!;
    expect(marker).toMatch(/^\x1b]777;yomni-ready=/);
    ptys[1]!.data?.("loading profile\r\n" + marker.slice(0, -2));
    expect(open).not.toHaveBeenCalled();
    expect(ptys[1]!.writes).toEqual([]);
    ptys[1]!.data?.(marker.slice(-2));
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    expect(ptys[1]!.writes).toEqual([]);
    accept();
    const result = await opened;
    expect(result.tabId).not.toBe(origin.tabId);
    expect(result.panelTitle).toBe(command.label);
    expect(ptys[0]!.writes).toEqual([]);
    expect(ptys[1]!.writes).toEqual(["echo first & echo second\r"]);
    ptys[1]!.data?.(marker);
    expect(ptys[1]!.writes).toHaveLength(1);

    const abandoned = control.runQuickCommand(origin.tabId, command, { ...context, signal: cancelled.signal });
    const failed = expect(abandoned).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(ptys[2]?.data).toBeDefined());
    cancelled.abort();
    await failed;
    ptys[2]!.data?.(markers[2]!);
    expect(ptys[2]!.writes).toEqual([]);
    expect(open).toHaveBeenCalledOnce();
    expect(control.list(context).terminals).toHaveLength(2);
  } finally {
    lifetime.abort();
  }
});

it("replays a clipped terminal escape without counting the prefix twice", async () => {
  const controller = new AbortController();
  const pty = new FakePty();
  const host = {
    ...processHost(
      () => controller.signal,
      () => pty,
    ),
    pluginId: "yomni.terminal",
    storagePath: "",
    grantedPermissions: new Set(["yomni.process.spawn"]),
    signal: controller.signal,
    config: {
      read: async () => ({
        revision: 0,
        values: { integratedShell: process.execPath },
        inherited: {},
        overrides: {},
        sources: {},
      }),
    },
    invalidateUi() {},
  } as never;
  const context = {
    sessionId: "session",
    runId: "run",
    projectId: "project",
    workspacePath: process.cwd(),
    signal: controller.signal,
  };
  const control = new TerminalControl(host);

  try {
    const { tabId } = await control.open({}, context, false);
    const port = control.port(tabId, context);
    const prefix = "\x1b[31";
    const retained = "m" + ".".repeat(999_999);
    pty.data?.(prefix + retained);
    const snapshot = port.snapshot();
    expect(snapshot.baseOffset).toBe(prefix.length);
    expect(snapshot.nextCursor).toBe(prefix.length + retained.length);
    expect(snapshot.raw.startsWith("\x1b[31m.")).toBe(true);
    expect(
      control.read({ tabId, cursor: snapshot.baseOffset }, context).raw,
    ).toBe(retained);

    const output = vi.fn();
    const dispose = port.subscribe(output, vi.fn());
    try {
      pty.data?.("ok");
      expect(output).toHaveBeenCalledWith({
        id: tabId,
        data: "ok",
        offset: snapshot.nextCursor,
      });
      expect(port.snapshot().raw.slice(0, 2)).toBe("..");
      expect(port.snapshot().nextCursor).toBe(snapshot.nextCursor + 2);

      pty.data?.("\x1b[");
      pty.data?.("0m");
      expect(output).toHaveBeenLastCalledWith({
        id: tabId,
        data: "0m",
        offset: snapshot.nextCursor + 4,
        midEscape: true,
      });
    } finally {
      dispose();
    }
  } finally {
    controller.abort();
  }
});

it("opens, controls, focuses, lists and closes scoped PTY tabs", async () => {
  const controller = new AbortController();
  const opened: { id: string; resource?: string }[] = [];
  const host = {
    ...processHost(
      () => controller.signal,
      () => {
        const p = new FakePty();
        spawned.push(p);
        return p;
      },
    ),
    pluginId: "yomni.terminal",
    storagePath: "",
    grantedPermissions: new Set(["yomni.process.spawn"]),
    signal: controller.signal,
    config: {
      read: async () => ({
        revision: 0,
        values: { integratedShell: process.execPath },
        inherited: {},
        overrides: {},
        sources: {},
      }),
    },
    panels: {
      open: async (id: string, resource?: string) => {
        opened.push({ id, ...(resource ? { resource } : {}) });
      },
      close: async () => {},
    },
    invalidateUi() {},
  } as never;
  const context = {
    sessionId: "session",
    runId: "run",
    toolCallId: "call",
    projectId: "project",
    workspacePath: process.cwd(),
    signal: controller.signal,
  };
  const control = new TerminalControl(host);
  const first = await control.open({}, context);
  expect(opened[0]?.id).toBe("yomni.terminal.panel");
  expect(JSON.parse(opened[0]?.resource || "{}").tabId).toBe(first.tabId);
  await control.send({ input: "echo hello" }, context);
  expect(spawned[0]?.writes.at(-1)).toBe("echo hello\r");
  await control.send({ tabId: first.tabId, keys: ["up", "enter"] }, context);
  expect(spawned[0]?.writes.at(-1)).toBe("\x1b[A\r");
  await control.send(
    { keys: [" Control+C ", "ctrl+a", "ctrl+r", "return"] },
    context,
  );
  expect(spawned[0]?.writes.at(-1)).toBe("\x03\x01\x12\r");
  spawned[0]?.data?.("hello\r\n");
  const read = control.read({ tabId: first.tabId, cursor: 0 }, context);
  expect(read.text).toContain("hello");
  await control.resize({ tabId: first.tabId, cols: 120, rows: 40 }, context);
  expect([spawned[0]?.cols, spawned[0]?.rows]).toEqual([120, 40]);
  const waited = await control.wait(
    { tabId: first.tabId, timeoutMs: 1000, idleMs: 100 },
    context,
  );
  expect(waited.text).toContain("hello");
  const second = await control.open({}, context);
  expect(control.list(context).terminals).toHaveLength(2);
  await control.focus({ tabId: first.tabId }, context);
  expect(control.list(context).activeTabId).toBe(first.tabId);
  expect(
    (await control.close({ tabId: first.tabId }, context)).activeTabId,
  ).toBe(second.tabId);
  expect(control.list(context).terminals).toHaveLength(1);
  controller.abort();
});

it("rejects cross-conversation access and ambiguous send input", async () => {
  const controller = new AbortController();
  const host = {
    ...processHost(
      () => controller.signal,
      () => {
        const p = new FakePty();
        spawned.push(p);
        return p;
      },
    ),
    pluginId: "yomni.terminal",
    storagePath: "",
    grantedPermissions: new Set(["yomni.process.spawn"]),
    signal: controller.signal,
    config: {
      read: async () => ({
        revision: 0,
        values: { integratedShell: process.execPath },
        inherited: {},
        overrides: {},
        sources: {},
      }),
    },
    panels: { open: async () => {}, close: async () => {} },
  } as never;
  const context = {
    sessionId: "a",
    runId: "r",
    toolCallId: "c",
    projectId: "p",
    workspacePath: process.cwd(),
    signal: controller.signal,
  };
  const control = new TerminalControl(host);
  const terminal = await control.open({}, context);
  expect(() =>
    control.read({ tabId: terminal.tabId }, { ...context, sessionId: "b" }),
  ).toThrow("unavailable");
  await expect(
    control.send(
      { tabId: terminal.tabId, input: "x", keys: ["enter"] },
      context,
    ),
  ).rejects.toThrow("exactly one");
  controller.abort();
});

it("returns a scoped agent terminal after graceful exit and history cleanup", async () => {
  const scope = new AbortController();
  const pty = new FakePty();
  const closePanel = vi.fn(async () => {});
  const control = new TerminalControl({
    ...processHost(() => scope.signal, () => pty),
    pluginId: "yomni.terminal",
    signal: scope.signal,
    panels: { close: closePanel },
  } as never);
  const context = {
    sessionId: "agent-chat",
    runId: "run",
    projectId: "project",
    workspacePath: process.cwd(),
    signal: scope.signal,
  };
  const agentPanel = JSON.stringify({ agentLaunchTicket: "a-redeemed-ticket" });
  const requestFinish = vi.fn().mockRejectedValueOnce(
    Object.assign(new Error("Agent is busy"), { code: "managed-terminal-busy" }),
  );
  let finishCleanup!: () => void;
  const cleanup = new Promise<void>((resolve) => { finishCleanup = resolve; });
  const release = vi.fn(() => cleanup);
  await control.open({}, context, false, agentPanel, {
    name: "External agent",
    executable: process.execPath,
    args: [],
    signal: scope.signal,
    requestFinish,
    release,
  });
  await expect(control.finishAgent(agentPanel, { ...context, sessionId: "other" }))
    .resolves.toEqual({ ok: true });
  expect(requestFinish).not.toHaveBeenCalled();
  await expect(control.finishAgent(agentPanel, context)).resolves.toEqual({ ok: false, reason: "busy" });
  expect(release).not.toHaveBeenCalled();
  const returning = control.finishAgent(agentPanel, context, true);
  expect(requestFinish).toHaveBeenLastCalledWith({ interrupt: true });
  expect(release).not.toHaveBeenCalled();
  pty.exit?.({ exitCode: 0 });
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
  expect(closePanel).not.toHaveBeenCalled();
  finishCleanup();
  await expect(returning).resolves.toMatchObject({ ok: true });
  expect(control.list(context).terminals).toHaveLength(0);
  scope.abort();
});

it.each(["exit", "close", "revoke", "startup failure"] as const)(
  "releases a managed model lease exactly once on %s",
  async (outcome) => {
    const scope = new AbortController();
    const lease = new AbortController();
    const pty = new FakePty();
    const control = new TerminalControl({
      ...processHost(
        () => scope.signal,
        () => {
          if (outcome === "startup failure") throw new Error("PTY startup failed");
          return pty;
        },
      ),
      pluginId: "yomni.terminal",
      signal: scope.signal,
      panels: { open: async () => {}, close: async () => {} },
    } as never);
    const context = {
      sessionId: "managed",
      runId: "run",
      projectId: "project",
      workspacePath: process.cwd(),
      signal: scope.signal,
    };
    const release = vi.fn(async () => lease.abort());
    const onStarted = vi.fn(async () => {});
    const opening = control.open({}, context, false, undefined, {
      name: "Managed agent",
      executable: process.execPath,
      args: [],
      signal: lease.signal,
      release,
      onStarted,
    });
    if (outcome === "startup failure") {
      await expect(opening).rejects.toThrow("PTY startup failed");
      expect(onStarted).not.toHaveBeenCalled();
    } else {
      const tab = await opening;
      expect(onStarted).toHaveBeenCalledOnce();
      expect(release).not.toHaveBeenCalled();
      if (outcome === "exit") {
        pty.exit?.({ exitCode: 2 });
        expect(control.list(context).terminals).toMatchObject([
          { tabId: tab.tabId, alive: false, exitCode: 2 },
        ]);
        await control.close({ tabId: tab.tabId }, context);
      } else if (outcome === "close") {
        await control.close({ tabId: tab.tabId }, context);
      } else {
        const kill = vi.spyOn(pty, "kill");
        lease.abort();
        expect(kill).toHaveBeenCalledOnce();
        expect(control.list(context).terminals).toHaveLength(0);
      }
    }
    scope.abort();
    await Promise.resolve();
    expect(release).toHaveBeenCalledOnce();
  },
);
