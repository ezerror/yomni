import { recordWorkbenchTiming } from "../../app/timing";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { runApi } from "../../app/run-api";
import { connectRunStreams, RunStreamStore } from "./run-stream-store";
export {
  emptyStream,
  type StreamState,
  RunStreamStore,
} from "./run-stream-store";

/** Own the transport independently from React's render subscriptions. */
export function useRunStreamStore(
  onFinished: () => Promise<void>,
  sessionId?: string,
): RunStreamStore {
  const [store] = useState(() => new RunStreamStore());
  const finished = useRef(onFinished);
  finished.current = onFinished;
  useEffect(
    () =>
      connectRunStreams(
        store,
        runApi,
        () => finished.current(),
        sessionId,
        (id) => {
          void recordWorkbenchTiming({
            phase: "renderer.run.event",
            traceId: crypto.randomUUID(),
            sessionId: id,
          }).catch(() => {});
        },
      ),
    [store, sessionId],
  );
  return store;
}

export function useSessionRunStream(store: RunStreamStore, sessionId: string) {
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(sessionId, listener),
    [store, sessionId],
  );
  const snapshot = useCallback(
    () => store.getSession(sessionId),
    [store, sessionId],
  );
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** App chrome only needs lifecycle changes, never accumulated model text. */
export function useRunningSessions(store: RunStreamStore) {
  return useSyncExternalStore(
    store.subscribeRunning,
    store.getRunning,
    store.getRunning,
  );
}

/** Compatibility for scoped child views that consume their stream record. */
export function useRunStreams(
  onFinished: () => Promise<void>,
  sessionId?: string,
) {
  const store = useRunStreamStore(onFinished, sessionId);
  return useSyncExternalStore(store.subscribeAll, store.getAll, store.getAll);
}
