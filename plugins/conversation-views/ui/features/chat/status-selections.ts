type Selection = { profileId: string; remoteWorkspace: boolean | undefined };
type Subscribe = (listener: () => void) => () => void;

/** An editor may report its model while another conversation is still on screen.
 * Only status subscribers need to check whether their visible model changed. */
export function createStatusSelections(subscribeDock: Subscribe) {
  const selections = new Map<string, Selection>();
  const listeners = new Set<() => void>();
  return {
    get: (scope: string) => selections.get(scope),
    update(scope: string, profileId: string, remoteWorkspace: boolean | undefined) {
      const current = selections.get(scope);
      if (current?.profileId === profileId && current.remoteWorkspace === remoteWorkspace)
        return;
      selections.delete(scope);
      selections.set(scope, { profileId, remoteWorkspace });
      if (selections.size > 6) {
        const oldest = selections.keys().next();
        if (!oldest.done) selections.delete(oldest.value);
      }
      for (const notify of listeners) notify();
    },
    subscribe(notify: () => void) {
      const listener = () => notify();
      const stop = subscribeDock(listener);
      listeners.add(listener);
      return () => {
        stop();
        listeners.delete(listener);
      };
    },
  };
}
