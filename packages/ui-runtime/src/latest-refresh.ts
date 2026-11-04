/** Serialize refreshes within one owning scope, retaining only a pending latest pass. */
export function createLatestRefresh(
  run: (isCurrent: () => boolean) => Promise<void>,
) {
  let active = true;
  let revision = 0;
  let pending: Promise<void> | undefined;
  return {
    /** Every waiter completes after changes received during its refresh are read. */
    refresh(): Promise<void> {
      if (!active) return Promise.resolve();
      ++revision;
      if (!pending) {
        let resolve!: () => void;
        let reject!: (error: unknown) => void;
        const operation = new Promise<void>((done, failed) => {
          resolve = done;
          reject = failed;
        });
        pending = operation;
        void (async () => {
          try {
            while (active) {
              const selected = revision;
              const isCurrent = () => active && selected === revision;
              try {
                await run(isCurrent);
              } catch (error) {
                if (isCurrent()) throw error;
              }
              if (selected === revision) return;
            }
          } finally {
            if (pending === operation) pending = undefined;
          }
        })().then(resolve, reject);
        return operation;
      }
      return pending;
    },
    get pending() {
      return pending !== undefined;
    },
    dispose() {
      active = false;
      ++revision;
    },
  };
}
