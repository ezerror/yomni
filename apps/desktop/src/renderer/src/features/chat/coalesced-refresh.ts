/** Serialize refreshes; bursts request one trailing refresh using the latest scope. */
export function coalescedRefresh() {
  let pending: (() => Promise<void>) | undefined;
  let running: Promise<void> | undefined;
  return (refresh: () => Promise<void>): Promise<void> => {
    pending = refresh;
    if (!running) {
      running = Promise.resolve().then(async () => {
        try {
          while (pending) {
            const next = pending;
            pending = undefined;
            try {
              await next();
            } catch (cause) {
              // A newer request supersedes this failure; its result is authoritative.
              if (!pending) throw cause;
            }
          }
        } finally {
          running = undefined;
        }
      });
    }
    return running;
  };
}
