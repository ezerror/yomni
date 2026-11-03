import type { ModelStreamEvent } from "@anypal/contracts";
import { clearTimeout, setTimeout } from "node:timers";

const PREVIEW_INTERVAL_MS = 32;

/** Batch raw preview fragments before crossing the tool service boundary. */
export async function* toolInputBatches(
  events: AsyncIterable<ModelStreamEvent>,
  signal: AbortSignal,
): AsyncGenerator<ModelStreamEvent> {
  const iterator = events[Symbol.asyncIterator]();
  const read = async () => {
    try {
      return { result: await iterator.next() } as const;
    } catch (error) {
      return { error } as const;
    }
  };
  let next = read();
  let ended = false;
  try {
    while (true) {
      signal.throwIfAborted();
      const current = await next;
      if ("error" in current) {
        ended = true;
        throw current.error;
      }
      if (current.result.done) {
        ended = true;
        return;
      }
      const event = current.result.value;
      if (event.type !== "tool-input-delta" || event.reset || event.preview) {
        yield event;
        next = read();
        continue;
      }

      const parts = [event.delta];
      const deadline = performance.now() + PREVIEW_INTERVAL_MS;
      let timer: ReturnType<typeof setTimeout> | number | undefined;
      const tick = new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, PREVIEW_INTERVAL_MS);
      });
      try {
        next = read();
        while (performance.now() < deadline) {
          const following = await Promise.race([next, tick]);
          if (!following || "error" in following || following.result.done)
            break;
          const fragment = following.result.value;
          if (
            fragment.type !== "tool-input-delta" ||
            fragment.reset ||
            fragment.preview ||
            fragment.id !== event.id ||
            fragment.name !== event.name
          )
            break;
          parts.push(fragment.delta);
          next = read();
        }
      } finally {
        clearTimeout(timer);
      }
      signal.throwIfAborted();
      yield { ...event, delta: parts.join("") };
    }
  } finally {
    if (!ended) await iterator.return?.();
  }
}
