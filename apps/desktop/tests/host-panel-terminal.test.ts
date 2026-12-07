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
function fixture() {
  let output!: (event: TerminalOutputEvent) => void;
  let exit!: (event: TerminalExitEvent) => void;
  let revoked = false;
  const stop = vi.fn();
  const port: PluginTerminalPort = {
    processId: "process-a",
    snapshot: () => {
      if (revoked) throw new Error("revoked");
      return {
        id: "pty-a",
        shell: "pwsh",
        cwd: "a",
        raw: "replay",
        baseOffset: 0,
        nextCursor: 6,
        alive: true,
        exitCode: null,
      };
    },
    write: vi.fn(),
    resize() {},
    close: vi.fn(),
    subscribe: vi.fn((a, b) => {
      output = a;
      exit = b;
      return stop;
    }),
  };
  return {
    stream: new HostPanelTerminal(port),
    port,
    stop,
    output: (data = "next", offset = 6) => output({ id: "pty-a", data, offset }),
    exit: () => exit({ id: "pty-a", exitCode: 0 }),
    revoke: () => {
      revoked = true;
    },
  };
}
describe("host panel PTY stream", () => {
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
