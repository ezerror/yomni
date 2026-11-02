import type { ConversationWorkflowRun as RunSnapshot } from "@anypal/contracts/conversation-workflow";
import type { RunEvent } from "@anypal/contracts";

/** Subscribe before reading; replay only events newer than the host snapshot. */
export function subscribeRuns(
  api: {
    list(): Promise<readonly RunSnapshot[]>;
    onEvent(callback: (event: RunEvent) => void): () => void;
  },
  snapshots: (items: readonly RunSnapshot[]) => void,
  event: (item: RunEvent) => void,
): () => void {
  let alive = true;
  let pending: RunEvent[] | undefined = [];
  const off = api.onEvent((item) => {
    if (!alive) return;
    if (pending) pending.push(item);
    else event(item);
  });
  void api
    .list()
    .then((items) => {
      if (!alive) return;
      snapshots(items);
      const cursors = new Map(
        items.map((item) => [item.sessionId, item.eventSequence ?? 0]),
      );
      const buffered = pending!;
      pending = undefined;
      for (const item of buffered)
        if (
          (item.eventSequence ?? Infinity) > (cursors.get(item.sessionId) ?? 0)
        )
          event(item);
    })
    .catch(() => {
      if (!alive) return;
      const buffered = pending ?? [];
      pending = undefined;
      for (const item of buffered) event(item);
    });
  return () => {
    alive = false;
    pending = undefined;
    off();
  };
}
