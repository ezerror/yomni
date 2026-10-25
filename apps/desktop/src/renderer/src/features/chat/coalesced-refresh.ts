/** Serialize refreshes; bursts request one trailing refresh using the latest scope. */
export function coalescedRefresh() {
  let pending: (() => Promise<void>) | undefined;
  let running: Promise<void> | undefined;
  return (refresh: () => Promise<void>): Promise<void> => {
    pending = refresh;
    if (!running) {
      running = Promise.resolve()
        .then(async () => {
          while (pending) {
            const next = pending;
            pending = undefined;
            await next();
          }
        })
        .finally(() => {
          running = undefined;
        });
    }
    return running;
  };
}
