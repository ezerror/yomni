/** Create one cache per owning plugin lifetime or authorized transport.
 * Scope only narrows that boundary. Never store credentials or live ports.
 * Values are shared read-only. Each caller must be admitted before reading. */
export type CacheScope =
  | { level: "application" }
  | { level: "account"; account: string }
  | { level: "project"; project: string; workspace: string }
  | { level: "session"; project: string; session: string }
  | { level: "component"; instance: string };

type Entry<T> = {
  version: string;
  pending: Promise<T>;
  expires: number;
  bytes: number;
  settled: boolean;
};

export function createScopedReadCache<T>(policy: {
  maxEntries: number;
  maxBytes: number;
  ttlMs: number;
  size(value: T): number;
}) {
  const { maxEntries, maxBytes, ttlMs, size: measure } = policy;
  if (![maxEntries, maxBytes, ttlMs].every(n => Number.isSafeInteger(n) && n > 0))
    throw new RangeError("Cache limits must be positive safe integers");
  const entries = new Map<string, Entry<T>>();
  let bytes = 0, hits = 0, joins = 0, misses = 0, evictions = 0;
  const keyOf = (scope: CacheScope, key: string) => {
    switch (scope.level) {
      case "application": return JSON.stringify([scope.level, key]);
      case "account": return JSON.stringify([scope.level, scope.account, key]);
      case "project": return JSON.stringify([scope.level, scope.project, scope.workspace, key]);
      case "session": return JSON.stringify([scope.level, scope.project, scope.session, key]);
      case "component": return JSON.stringify([scope.level, scope.instance, key]);
    }
  };
  function remove(key: string) {
    const entry = entries.get(key);
    if (entry) bytes -= entry.bytes;
    entries.delete(key);
  }
  function trim() {
    while (entries.size && (entries.size > maxEntries || bytes > maxBytes)) {
      remove(entries.keys().next().value!);
      evictions++;
    }
  }
  return {
    read(scope: CacheScope, name: string, version: string, load: () => Promise<T>): Promise<T> {
      const key = keyOf(scope, name);
      const previous = entries.get(key);
      if (previous?.version === version && (!previous.settled || previous.expires > performance.now())) {
        entries.delete(key);
        entries.set(key, previous);
        if (previous.settled) hits++;
        else joins++;
        return previous.pending;
      }
      remove(key);
      misses++;
      const pending = Promise.resolve().then(load);
      const entry = { pending, version, expires: 0, bytes: 0, settled: false };
      entries.set(key, entry);
      trim();
      void pending.then(value => {
        // A newer generation or explicit invalidation wins over late producers.
        if (entries.get(key) !== entry) return;
        let size: number;
        try { size = measure(value); } catch { return remove(key); }
        if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) return remove(key);
        entry.bytes = size;
        entry.settled = true;
        entry.expires = performance.now() + ttlMs;
        bytes += size;
        trim();
      }, () => {
        if (entries.get(key) === entry) remove(key);
      });
      return pending;
    },
    invalidate(scope: CacheScope, name: string) { remove(keyOf(scope, name)); },
    clear() { entries.clear(); bytes = 0; },
    stats: () => ({ entries: entries.size, bytes, hits, joins, misses, evictions }),
  };
}
