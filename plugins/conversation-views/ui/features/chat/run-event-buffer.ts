import type { RunEvent } from "@yomni/contracts";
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
        event.type !== "model.thinking.delta" &&
        event.type !== "tool.output.delta" &&
        event.type !== "model.activity"
      ) {
        flush();
        deliver(event);
        return;
      }
      const last = pending.at(-1);
      if (
        last?.type === "model.activity" &&
        event.type === "model.activity" &&
        last.sessionId === event.sessionId &&
        last.runId === event.runId &&
        last.message.id === event.message.id
      ) {
        pending[pending.length - 1] = event;
        return;
      }
      if (
        last &&
        event.type !== "model.activity" &&
        last.type === event.type &&
        last.sessionId === event.sessionId &&
        last.runId === event.runId &&
        (event.type !== "tool.output.delta" ||
          (last.type === event.type && last.toolCallId === event.toolCallId)) &&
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
