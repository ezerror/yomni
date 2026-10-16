// Temporary development-only tracing; batch console transport off the drag path.
const key = Symbol.for("pal.terminal.resize-diagnostics");
type Trace = (stage: string, fields: Record<string, number>) => void;
const registry = globalThis as typeof globalThis & { [key]?: Trace };
if (import.meta.env.DEV && !registry[key]) {
  let events: { stage: string; at: number; fields: Record<string, number> }[] =
    [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  registry[key] = (stage, fields) => {
    if (events.length < 512)
      events.push({
        stage,
        at: performance.timeOrigin + performance.now(),
        fields,
      });
    timer ??= setTimeout(() => {
      timer = undefined;
      const batch = events;
      events = [];
      console.info("[pal-terminal-resize]" + JSON.stringify(batch));
    }, 200);
  };
}
export const traceTerminalResize: Trace = (stage, fields) =>
  registry[key]?.(stage, fields);
