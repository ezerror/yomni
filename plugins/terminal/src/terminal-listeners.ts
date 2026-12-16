/** A closed panel must not interrupt other observers or process cleanup. */
export function notifyTerminalListeners<T>(
  listeners: Set<T>,
  send: (listener: T) => void,
) {
  for (const listener of [...listeners]) {
    if (!listeners.has(listener)) continue;
    try {
      send(listener);
    } catch {
      listeners.delete(listener);
      console.warn("[terminal] Detached a failed terminal listener");
    }
  }
}
