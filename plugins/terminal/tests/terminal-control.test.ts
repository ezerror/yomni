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
