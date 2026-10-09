import type { RunEvent } from "@modera/contracts";
/** Batch text deltas on a bounded timer, flushing before every lifecycle boundary. */
export function bufferRunEvents(
  deliver: (event: RunEvent) => void,
  interval = 32,
) {
  let pending: RunEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const events = pending;
    pending = [];
    for (const event of events) deliver(event);
  };
  return {
    push(event: RunEvent) {
      if (
        event.type !== "model.text.delta" &&
        event.type !== "model.thinking.delta"
      ) {
        flush();
        deliver(event);
        return;
      }
      const last = pending.at(-1);
      if (
        last &&
        last.type === event.type &&
        last.sessionId === event.sessionId &&
        last.runId === event.runId &&
        "delta" in last
      )
        pending[pending.length - 1] = {
          ...event,
          delta: last.delta + event.delta,
        };
      else pending.push(event);
      if (timer === undefined) timer = setTimeout(flush, interval);
    },
    dispose() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      pending = [];
    },
  };
}
