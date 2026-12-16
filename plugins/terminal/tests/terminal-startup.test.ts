import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { monitorTerminalStartup, terminalStartupNotice, TERMINAL_STARTUP_MS } from "../ui/terminal-startup";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function windowFixture() {
  let onRender: () => void = () => {};
  let text = "";
  const dispose = vi.fn();
  const refresh = vi.fn();
  const record = vi.fn();
  const notice = vi.fn();
  const terminal = {
    rows: 3, cols: 12,
    buffer: { active: {
      viewportY: 10,
      getLine(row: number) {
        return { translateToString: () => row === 12 ? text : row < 10 ? "old history" : " " };
      },
    } },
    onRender(listener: () => void) {
      onRender = listener;
      return { dispose };
    },
    refresh,
  };
  const monitor = monitorTerminalStartup(
    terminal as unknown as Parameters<typeof monitorTerminalStartup>[0], record, notice,
  );
  monitor.active(true);
  return {
    monitor, record, notice, dispose, refresh,
    text(value: string) { text = value; },
    paint() { onRender(); },
  };
}

it.each(["attach", "output", "parse", "render", "blank"])(
  "locates a delayed first screen at %s and records recovery once without terminal content",
  (stage) => {
    const f = windowFixture();
    f.paint();
    if (stage !== "attach") f.monitor.attached(false);
    if (!["attach", "output"].includes(stage)) f.monitor.output();
    if (stage === "render" || stage === "blank") f.monitor.parsed();
    if (stage === "render") f.text("never export this");
    if (stage === "blank") f.paint();
    vi.advanceTimersByTime(TERMINAL_STARTUP_MS - 1);
    expect(f.notice).not.toHaveBeenCalled();
    vi.advanceTimersByTime(TERMINAL_STARTUP_MS * 2 + 1);
    expect(f.notice).toHaveBeenCalledTimes(1);
    expect(f.record.mock.calls).toEqual([[{
      operation: "terminal.view.wait." + stage, level: "warn", durationMs: TERMINAL_STARTUP_MS,
    }]]);
    expect(f.refresh).toHaveBeenCalledTimes(stage === "render" ? 1 : 0);
    if (stage === "attach") f.monitor.attached(false);
    f.monitor.output();
    f.monitor.parsed();
    f.text("never export this");
    f.paint();
    f.paint();
    f.monitor.dispose();
    expect(f.dispose).toHaveBeenCalledTimes(1);
    expect(f.record).toHaveBeenCalledTimes(2);
    expect(f.record).toHaveBeenLastCalledWith({
      operation: "terminal.view.recovered", level: "info", durationMs: TERMINAL_STARTUP_MS * 3,
    });
  },
);

it("ignores old history and skips background time when checking a new first frame", () => {
  const f = windowFixture();
  f.monitor.attached(false);
  f.monitor.output();
  f.monitor.parsed();
  f.paint();
  f.monitor.active(false);
  vi.advanceTimersByTime(3 * TERMINAL_STARTUP_MS);
  expect(f.record).not.toHaveBeenCalled();
  f.monitor.active(true);
  vi.advanceTimersByTime(0.5 * TERMINAL_STARTUP_MS);
  f.text("ready");
  f.paint();
  vi.runAllTimers();
  expect(f.record.mock.calls).toEqual([[{
    operation: "terminal.view.visible", level: "info", durationMs: TERMINAL_STARTUP_MS * 3.5,
  }]]);
  expect(f.notice).not.toHaveBeenCalled();
  expect(f.dispose).toHaveBeenCalledTimes(1);
});

it("handles a replay-only screen, or an immediate exit with no notice", () => {
  const restored = windowFixture();
  restored.monitor.attached(true);
  restored.text("restored");
  restored.paint();
  const exited = windowFixture();
  exited.monitor.dispose();
  exited.monitor.active(true);
  vi.runAllTimers();
  expect(restored.record.mock.calls[0]?.[0].operation).toBe("terminal.view.visible");
  expect(exited.notice).not.toHaveBeenCalled();
  expect(exited.record).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("explains how to avoid a duplicate submission in both host languages", () => {
  expect(terminalStartupNotice("zh-CN")).toContain("避免重复发送");
  expect(terminalStartupNotice("en")).toContain("return to chat");
});
