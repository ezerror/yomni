import { observePluginChanges } from "../services";
import { observeAccountSession } from "../services";
import type { PluginCatalogSnapshot } from "@anypal/contracts/plugin-catalog";
import { scopedPlugins } from "../services";

type ReadCatalog = (
  projectId?: string | null,
  sessionId?: string,
  options?: { refresh?: boolean },
) => Promise<PluginCatalogSnapshot>;

/** UI snapshots only. Command authorization always belongs to the host. */
export function createPluginCatalogReader(load: ReadCatalog) {
  let revision = 0;
  let accountRevision = 0;
  const entries = new Map<string, ReturnType<ReadCatalog>>();
  const snapshots = new Map<string, Awaited<ReturnType<ReadCatalog>>>();
  const invalidate = (accountChanged = false) => {
    revision++;
    if (accountChanged) accountRevision++;
    entries.clear();
    snapshots.clear();
  };
  const read: ReadCatalog = (projectId, sessionId, options) => {
    if (options?.refresh) invalidate();
    const key = JSON.stringify([projectId, sessionId ?? null]);
    const existing = entries.get(key);
    if (existing) return existing;
    const startedRevision = revision;
    const startedAccount = accountRevision;
    const pending = load(projectId, sessionId, options).then((value) => {
      if (startedAccount !== accountRevision)
        throw new Error("Plugin catalog account changed during read");
      // A lifecycle notification can arrive while IPC is completing. Drop
      // the old value and join the new read instead of showing stale UI or
      // turning an ordinary invalidation into a visible load error.
      if (startedRevision !== revision) return read(projectId, sessionId);
      if (entries.get(key) === pending) snapshots.set(key, value);
      return value;
    });
    entries.set(key, pending);
    // Bound idle UI scopes without extending the lifetime of old sessions.
    if (entries.size > 64) {
      const oldest = entries.keys().next().value!;
      entries.delete(oldest);
      snapshots.delete(oldest);
    }
    void pending.catch(() => {
      if (entries.get(key) === pending) entries.delete(key);
    });
    return pending;
  };
  const peek = (projectId: Parameters<ReadCatalog>[0], sessionId?: string) =>
    snapshots.get(JSON.stringify([projectId, sessionId ?? null]));
  return { read, peek, invalidate };
}

let client: ReturnType<typeof createPluginCatalogReader> | undefined;
export const peekPluginCatalog = (
  projectId: Parameters<ReadCatalog>[0],
  sessionId?: string,
) => client?.peek(projectId, sessionId);
const subscriptions: (() => void)[] = [];

/** One reader per main renderer, shared by menus, theme and plugin UI. */
export const readPluginCatalog: ReadCatalog = (...args) => {
  if (!client) {
    client = createPluginCatalogReader((...input) =>
      scopedPlugins(input[0], input[1]).list(input[2]),
    );
    subscriptions.push(
      observePluginChanges(() => client!.invalidate()),
      observeAccountSession(() => client!.invalidate(true)),
    );
  }
  return client.read(...args);
};

if (import.meta.hot)
  import.meta.hot.dispose(() => {
    client?.invalidate(true);
    for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
    client = undefined;
  });
