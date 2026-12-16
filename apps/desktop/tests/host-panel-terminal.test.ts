import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";
import { describe, it, expect, vi } from "vitest";
import {
  HostPanelTerminal,
  HostPanelTerminals,
} from "../src/main/plugin-surfaces/host-panel-terminal";
import type {
  PluginTerminalPort,
  TerminalOutputEvent,
  TerminalExitEvent,
} from "@yomni/contracts";
function fixture(milestone?: (stage: string, durationMs: number) => void) {
  let output!: (event: TerminalOutputEvent) => void;
  let exit!: (event: TerminalExitEvent) => void;
  let revoked = false;
  let raw = "replay";
  let baseOffset = 0;
  const stop = vi.fn();
  const resume = vi.fn();
  const port: PluginTerminalPort = {
    processId: "process-a",
    snapshot: () => {
      if (revoked) throw new Error("revoked");
      return {
        id: "pty-a",
        shell: "pwsh",
        cwd: "a",
        raw,
        baseOffset,
        nextCursor: baseOffset + raw.length,
        alive: true,
        exitCode: null,
      };
    },
    write: vi.fn(),
    pauseOutput: vi.fn(() => resume),
    resize() {},
    close: vi.fn(),
    subscribe: vi.fn((a, b) => {
      output = a;
      exit = b;
      return stop;
    }),
  };
  return {
    stream: new HostPanelTerminal(port, undefined, "pty-a", milestone),
    port,
    stop,
    resume,
    output: (data = "next", offset = baseOffset + raw.length) => {
      raw += data;
      output({ id: "pty-a", data, offset });
    },
    retain(data: string, offset: number) { raw = data; baseOffset = offset; },
    exit: () => exit({ id: "pty-a", exitCode: 0 }),
    revoke: () => {
      revoked = true;
    },
  };
}
describe("host panel PTY stream", () => {
  it("reports only the first delivery and accepted parser acknowledgement for each attachment", () => {
    const mark = vi.fn();
    const f = fixture(mark);
    f.stream.attach(vi.fn(), true);
    f.stream.acknowledge("foreign", 6);
    f.stream.acknowledge("pty-a", 8);
    expect(mark.mock.calls.map(([name]) => name)).toEqual(["attached", "output"]);
    f.stream.acknowledge("pty-a", 6);
    f.output("private payload");
    f.stream.acknowledge("pty-a", 8);
    f.stream.attach(vi.fn(), true);
    f.stream.acknowledge("pty-a", 7);
    expect(mark.mock.calls.map(([name]) => name)).toEqual([
      "attached", "output", "parsed", "attached", "output", "parsed",
    ]);
    expect(mark.mock.calls.every((args) => args.length === 2 && Number.isInteger(args[1]))).toBe(true);
    f.stream.close();
  });
  it("distinguishes an inactive panel with pending output from a silent PTY", () => {
    const mark = vi.fn();
    const f = fixture(mark);
    f.retain("", 7);
    f.stream.attach(vi.fn(), true, false);
    f.stream.acknowledge("pty-a", 7);
    f.output("a");
    f.output("b");
    expect(mark.mock.calls.map(([name]) => name)).toEqual(["attached-hidden", "buffered"]);
    f.stream.setActive(true);
    f.stream.acknowledge("pty-a", 9);
    expect(mark.mock.calls.map(([name]) => name)).toEqual([
      "attached-hidden", "buffered", "output", "parsed",
    ]);
    f.stream.close();
  });
  it("holds local output until xterm parses it, then catches up in order", () => {
    const f = fixture(), receive = vi.fn();
    f.stream.attach(receive, true);
    const size = 256 * 1024;
    f.output("a".repeat(size));
    f.output("tail");
    expect(f.port.pauseOutput).toHaveBeenCalledTimes(1);
    expect(receive).toHaveBeenCalledTimes(1);
    f.stream.acknowledge("other", size + 6);
    expect(f.resume).not.toHaveBeenCalled();
    f.stream.acknowledge("pty-a", size + 6);
    expect(receive).toHaveBeenLastCalledWith({
      output: { id: "pty-a", data: "tail", offset: size + 6, midEscape: true },
    });
    expect(f.resume).toHaveBeenCalledTimes(1);
  });
  it("keeps hidden output off the renderer and replays the retained buffer before exit", () => {
    const f = fixture(), receive = vi.fn();
    f.stream.attach(receive, true);
    f.stream.setActive(false);
    f.retain("retained", 100);
    f.output(" tail");
    f.exit();
    expect(receive).not.toHaveBeenCalled();
    expect(f.port.pauseOutput).not.toHaveBeenCalled();
    f.stream.setActive(true);
    expect(receive.mock.calls).toEqual([
      [{ output: { id: "pty-a", data: "retained tail", replayCursor: 113 } }],
      [{ exit: { id: "pty-a", exitCode: 0 } }],
    ]);
  });
  it("replays the existing PTY and reuses one subscription across UI remounts", () => {
    const f = fixture(),
      receive = vi.fn();
    expect(f.stream.attach(receive).raw).toBe("replay");
    f.stream.attach(receive);
    f.output();
    f.exit();
    expect(f.port.subscribe).toHaveBeenCalledTimes(1);
    expect(receive).toHaveBeenCalledWith({
      output: { id: "pty-a", data: "next", offset: 6 },
    });
    expect(f.port.close).not.toHaveBeenCalled();
  });
  it("coalesces adjacent output in a burst without swallowing offset gaps or exit", () => {
    const f = fixture(), receive = vi.fn();
    f.stream.attach(receive);
    for (let index = 0; index < 100; index++) f.output("a", 6 + index);
    f.output("last", 110);
    f.exit();
    expect(receive.mock.calls).toEqual([
      [{ output: { id: "pty-a", data: "a", offset: 6 } }],
      [{ output: { id: "pty-a", data: "a".repeat(99), offset: 7 } }],
      [{ output: { id: "pty-a", data: "last", offset: 110 } }],
      [{ exit: { id: "pty-a", exitCode: 0 } }],
    ]);
  });
  it("closes once and rejects late output, exit and attach", () => {
    const f = fixture(),
      receive = vi.fn();
    f.stream.attach(receive);
    f.stream.close();
    f.stream.close();
    f.output();
    f.exit();
    expect(receive).not.toHaveBeenCalled();
    expect(f.stop).toHaveBeenCalledTimes(1);
    expect(f.port.close).toHaveBeenCalledTimes(1);
    expect(() => f.stream.attach(receive)).toThrow("closed");
  });
  it("rejects revoked output and subsequent replay", () => {
    const f = fixture(),
      receive = vi.fn();
    f.stream.attach(receive);
    f.output();
    receive.mockClear();
    f.output("late", 10);
    f.revoke();
    f.exit();
    expect(receive).not.toHaveBeenCalled();
    expect(() => f.stream.attach(receive)).toThrow("revoked");
  });
});

it("admits a host-rendered terminal only with a panel and process grant", () => {
  const controller = new AbortController();
  const contribution = {
    id: "example.term.panel",
    slot: "yomni.ui.panel" as const,
    hostRenderer: "terminal",
    nativeCapabilities: ["terminal" as const],
    requiredPermissions: ["yomni.process.spawn" as const],
    render: async () => ({ title: "Terminal", children: [] }),
    bindTerminal: () => fixture().port,
  };
  const registry = new UiRegistry(() => true);
  registry.register("example.term", contribution, controller.signal);
  const port = registry.bindTerminal(
    { id: contribution.id, sessionId: "s", locale: "en" },
    {
      projectId: "p",
      sessionId: "s",
      runId: "test",
      signal: controller.signal,
    },
  );
  expect(port.snapshot().id).toBe("pty-a");
  expect(port.processId).toBe("process-a");
  controller.abort();
  expect(() => port.snapshot()).toThrow();
  for (const invalid of [
    { ...contribution, requiredPermissions: [] },
    { ...contribution, slot: "yomni.conversation.header" as const },
    { ...contribution, nativeCapabilities: ["web-preview" as const] },
  ])
    expect(() =>
      new UiRegistry(() => true).register(
        "example.term",
        invalid,
        new AbortController().signal,
      ),
    ).toThrow();
});

it("keeps a bound terminal's process identity current after an in-place restart", () => {
  const controller = new AbortController();
  let processId = "process-a";
  const source: PluginTerminalPort = {
    ...fixture().port,
    get processId() { return processId; },
  };
  const bindTerminal = vi.fn(() => source);
  const registry = new UiRegistry(() => true);
  registry.register("example.term", {
    id: "example.term.panel",
    slot: "yomni.ui.panel",
    hostRenderer: "terminal",
    nativeCapabilities: ["terminal"],
    requiredPermissions: ["yomni.process.spawn"],
    render: async () => ({ title: "Terminal", children: [] }),
    bindTerminal,
  }, controller.signal);
  const bound = registry.bindTerminal(
    { id: "example.term.panel", sessionId: "s", locale: "en" },
    { projectId: "p", sessionId: "s", runId: "test", signal: controller.signal },
  );
  expect(bound.processId).toBe("process-a");
  processId = "process-b";
  expect(bound.processId).toBe("process-b");
  expect(bound.snapshot().id).toBe("pty-a");
  expect(bindTerminal).toHaveBeenCalledOnce();
  bound.close?.({ viewOnly: true });
  expect(source.close).toHaveBeenCalledExactlyOnceWith({ viewOnly: true });
  controller.abort();
});

it("reserves a replacement before render and releases its PTY only after the last panel closes", () => {
  const f = fixture();
  const pool = new HostPanelTerminals();
  const first = pool.reserve("same-resource");
  const stream = first.bind(f.port);
  stream.write("pty-a", "a");
  expect(f.port.write).toHaveBeenCalledWith("a");
  expect(() => stream.write("another-pty", "b")).toThrow("closed");
  expect(stream.resourceIds()).toEqual({
    processId: "process-a",
    terminalId: "pty-a",
  });
  const replacement = pool.reserve("same-resource");
  stream.close();
  expect(stream.resourceIds()).toBeUndefined();
  expect(f.port.close).not.toHaveBeenCalled();
  const next = replacement.bind(f.port);
  expect(next.attach(vi.fn()).id).toBe("pty-a");
  next.close();
  expect(f.port.close).toHaveBeenCalledTimes(1);
});
it("releases the view's stream and pressure while distinguishing a remount from explicit close", () => {
  const f = fixture();
  const groups = new HostPanelTerminals();
  const first = groups.reserve("tab").bind(f.port);
  first.attach(vi.fn(), true);
  f.output("x".repeat(257 * 1024));
  first.close(true);
  first.close();
  expect(f.stop).toHaveBeenCalledOnce();
  expect(f.resume).toHaveBeenCalledOnce();
  expect(f.port.close).toHaveBeenCalledExactlyOnceWith({ viewOnly: true });
  const next = groups.reserve("tab").bind(f.port);
  next.close();
  expect(f.port.close).toHaveBeenLastCalledWith();
  expect(f.port.close).toHaveBeenCalledTimes(2);
});

it("releases a failed replacement and never shares processes across resources", () => {
  const f = fixture(),
    g = fixture(),
    pool = new HostPanelTerminals();
  const first = pool.reserve("a").bind(f.port);
  const pending = pool.reserve("a");
  const other = pool.reserve("b").bind(g.port);
  first.close();
  pending.close();
  pending.close();
  expect(f.port.close).toHaveBeenCalledTimes(1);
  expect(g.port.close).not.toHaveBeenCalled();
  other.close();
  expect(g.port.close).toHaveBeenCalledTimes(1);
});
