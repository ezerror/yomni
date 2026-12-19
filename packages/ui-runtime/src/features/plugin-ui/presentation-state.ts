// Only a renderer and its own message entry share presentation state. Service
// handles, callback bindings and authorization remain private to each port.
export interface PresentationScope {
  account: string;
  owner: string;
  id: string;
  revision: number;
  projectId: string | undefined;
  sessionId: string;
}

type RecordState = { count: number; values: Map<string, unknown> };
const windows = new WeakMap<object, Map<string, RecordState>>();

export function retainPresentation(windowKey: object, scope: PresentationScope) {
  let records = windows.get(windowKey);
  if (!records) windows.set(windowKey, records = new Map());
  const key = JSON.stringify([
    scope.account, scope.owner, scope.id, scope.revision, scope.projectId, scope.sessionId,
  ]);
  let record = records.get(key);
  if (!record) {
    record = { count: 0, values: new Map() };
    records.set(key, record);
  }
  record.count++;
  let held = true;
  return {
    values: record.values,
    release() {
      if (!held) return;
      held = false;
      if (--record.count === 0) records.delete(key);
    },
  };
}
