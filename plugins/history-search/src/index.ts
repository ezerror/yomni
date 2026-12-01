import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { PluginModule, ServiceCallScope } from "@yomni/contracts/plugin";
import type {
  ConversationRecordSnapshot,
  ConversationRecordSummary,
} from "@yomni/contracts/conversation-records";
import { HISTORY_SEARCH_CONTRACT } from "@yomni/contracts/history-search";
import { HistoryIndexClient } from "./history-index-client";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";

const searchInput = z
  .object({
    projectId: z.string().min(1).optional(),
    query: z.string().min(1).max(200),
    offset: z.number().int().nonnegative().default(0),
  })
  .strict();

/** Owns the disposable search database and worker. Its input is only the public record contract. */
const activateContributions: PluginModule["activate"] = async (host) => {
  const records = host.services?.records;
  if (!records)
    throw new Error(
      "Enable a conversation record provider before using search",
    );
  await mkdir(host.storagePath, { recursive: true });
  const index = new HistoryIndexClient(
    join(__dirname, "history-index.worker.cjs"),
    join(host.storagePath, "search.sqlite"),
  );
  host.lifetime.defer(() => index.close());
  const revisions = new Map<string, number>();
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const pending = tail.then(operation, operation);
    tail = pending.then(
      () => {},
      () => {},
    );
    return pending;
  };
  host.lifetime.finalize(async () => {
    await tail;
  });
  const refresh = async (id: string, scope?: ServiceCallScope) => {
    const record = (await records.call(
      "get",
      { id },
      scope,
    )) as ConversationRecordSnapshot | null;
    if (!record || record.deletedAt || record.preferences.presentation?.searchable === false) {
      await index.remove(id);
      revisions.delete(id);
    } else if (revisions.get(id) !== record.revision) {
      await index.update(record);
      revisions.set(id, record.revision);
    }
  };
  const synchronize = async (scope?: ServiceCallScope) => {
    const current = (await records.call(
      "list",
      {},
      scope,
    )) as readonly ConversationRecordSummary[];
    await index.prune(current.filter((item) => item.preferences.presentation?.searchable !== false).map((item) => item.id));
    const ids = new Set(current.map((item) => item.id));
    for (const id of revisions.keys()) if (!ids.has(id)) revisions.delete(id);
    for (const record of current)
      if (revisions.get(record.id) !== record.revision)
        await refresh(record.id, scope);
  };
  // Register before the first snapshot so commits during bootstrap cannot fall in a gap.
  const changes = records.subscribe("changed", { signal: host.signal });
  const watching = (async () => {
    try {
      for await (const raw of changes) {
        const event = raw as { id: string };
        await serialize(() => refresh(event.id, { signal: host.signal }));
      }
    } catch (error) {
      if (!host.signal.aborted)
        console.warn("Conversation search updates stopped", error);
    }
  })();
  host.lifetime.defer(async () => {
    await changes.return?.();
    await watching;
  });
  await serialize(() => synchronize({ signal: host.signal }));
  return {
    services: {
      "yomni.history-search.query": {
        ...HISTORY_SEARCH_CONTRACT,
        methods: {
          search: {
            requiredPermissions: ["yomni.history.read"],
            async call(raw, scope) {
              const input = searchInput.parse(raw);
              if (scope.projectId && input.projectId !== scope.projectId)
                throw new Error("Search is outside the caller's project scope");
              return serialize(async () => {
                // A caller's completed deletion must be visible even if its event is still queued.
                await synchronize(scope);
                return index.search(input.projectId, input.query, input.offset);
              });
            },
          },
        },
      },
    },
    sessionDeleted: async (event) =>
      serialize(async () => {
        await index.remove(event.sessionId);
        revisions.delete(event.sessionId);
      }),
  };
};

export const activate: PluginModule["activate"] = async (host) =>
  agentSupportContributions(host, (await activateContributions(host)) ?? {});
