import type { DiagnosticEvent } from "@yomni/contracts";
import type { Terminal } from "@xterm/xterm";

export const TERMINAL_STARTUP_MS = 10_000;
type Stage = "attach" | "output" | "parse" | "render" | "blank";
type Screen = Pick<Terminal, "onRender" | "rows" | "cols" | "buffer" | "refresh">;

export function terminalStartupNotice(locale: string) {
  return locale.startsWith("zh")
    ? "智能体终端仍未显示内容。请稍候，或返回对话检查启动状态，避免重复发送。"
    : "The agent terminal is still blank. Wait or return to chat to check its status before sending again.";
}

// Look at the visible buffer only until a frame has text. Never send screen
// text, command lines, paths, keyboard events or terminal identifiers.
function hasText(terminal: Screen) {
  const buffer = terminal.buffer.active;
  for (let row = 0; row < terminal.rows; row++) {
    const line = buffer.getLine(buffer.viewportY + row);
    if (line?.translateToString(true, 0, terminal.cols).trim()) return true;
  }
  return false;
}

export function monitorTerminalStartup(
  terminal: Screen,
  record: (event: DiagnosticEvent) => void,
  notice: () => void,
) {
  const started = performance.now();
  let stage: Stage = "attach";
  let finished = false;
  let warned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const durationMs = () => Math.round(performance.now() - started);
  const dispose = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    render.dispose();
  };
  const render = terminal.onRender(() => {
    if (finished || stage === "attach" || stage === "output") return;
    if (!hasText(terminal)) {
      stage = "blank";
      return;
    }
    dispose();
    record({
      operation: warned ? "terminal.view.recovered" : "terminal.view.visible",
      level: "info", durationMs: durationMs(),
    });
  });
  const stalled = () => {
    if (finished || warned) return;
    warned = true;
    record({ operation: "terminal.view.wait." + stage, level: "warn", durationMs: durationMs() });
    notice();
    // Invalidate only the local canvas. Do not resize the PTY, repeat input,
    // reattach the panel or restart the agent to force a redraw.
    if (stage === "render" && hasText(terminal)) terminal.refresh(0, terminal.rows - 1);
  };
  return {
    active(visible: boolean) {
      if (finished || warned) return;
      if (!visible) {
        clearTimeout(timer);
        timer = undefined;
      } else {
        timer ??= setTimeout(stalled, TERMINAL_STARTUP_MS);
      }
    },
    attached(hasOutput: boolean) {
      stage = hasOutput ? "parse" : "output";
    },
    output() {
      if (stage === "output" || stage === "blank") stage = "parse";
    },
    parsed() {
      if (stage === "parse") stage = "render";
    },
    dispose,
  };
}
