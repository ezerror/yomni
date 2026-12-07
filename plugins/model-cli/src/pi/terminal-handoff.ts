import { access, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import type { PluginContext, ServiceCallContext } from "@yomni/contracts";
import {
  conversationRecordsClient,
  matchesRecordHistory,
  recordHistoryBase,
  recordMessages,
  restoreRecordMessages,
} from "@yomni/plugin-sdk/conversation-records";
import { fromNative, historyKey } from "./native-messages";
import type { PiPackageStore } from "./package-store";
import {
  PiSessionFile,
  piConversationDirectory,
  readPiChatBinding,
  savePiChatBinding,
} from "./session-file";

export async function preparePiHandoff(
  host: PluginContext,
  context: ServiceCallContext,
  packages: PiPackageStore,
  storage = host.storagePath,
) {
  const { sessionId, projectId } = context;
  const { recordsQuery: query, recordsWrite: write } = host.services ?? {};
  if (!sessionId || !query || !write)
    throw new Error("The Pi conversation is unavailable. Reopen it and retry.");
  const release = await packages.acquire(sessionId);
  try {
    const scope = { sessionId, ...(projectId ? { projectId } : {}), signal: host.signal };
    const records = conversationRecordsClient({ query, write });
    const record = await records.get({ id: sessionId }, scope);
    const directory = piConversationDirectory(storage, sessionId);
    const binding = await readPiChatBinding(directory);
    if (
      !record || record.projectId !== projectId || !binding ||
      historyKey(restoreRecordMessages(record.messages)) !== binding.history
    ) throw new Error("Finish a turn in Pi Chat before switching to Terminal.");
    const pending = await access(join(directory, "yomni-pending.json")).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return false;
      },
    );
    if (pending) throw new Error("Recover the interrupted Pi turn in Chat before switching.");

    // Only resume a file owned by this conversation's Pi storage.
    const file = join(await realpath(directory), basename(binding.file));
    if ((await realpath(file)) !== file)
      throw new Error("Pi conversation session has moved. Reopen it in Chat and retry.");
    const native = PiSessionFile.open(file);
    if (native.cwd !== binding.cwd || (binding.leaf !== undefined && native.leaf !== binding.leaf))
      throw new Error("Pi conversation history changed. Reopen it in Chat and retry.");
    let leaf = native.leaf;
    let base = await recordHistoryBase(record.messages);
    let work = Promise.resolve();
    const sync = () => {
      const task = work.then(async () => {
        const updated = PiSessionFile.open(file);
        if (updated.leaf === leaf) return;
        const imported = recordMessages(updated.entriesAfter(leaf).flatMap((entry) => {
          const message = entry.message;
          if (entry.type !== "message" || !["user", "assistant", "toolResult"].includes(message?.role))
            return [];
          return [{ ...fromNative(message), id: `pi-${entry.id}` }];
        }));
        for (let attempt = 0; attempt < 4; attempt++) {
          const current = await records.get({ id: sessionId }, scope);
          if (!current || current.projectId !== projectId || !await matchesRecordHistory(base, current.messages))
            throw new Error("Pi conversation history changed while Terminal was open.");
          const ids = new Set(current.messages.map(({ id }) => id));
          const added = imported.filter(({ id }) => !ids.has(id));
          // Any concurrent transcript append must be an already committed Pi import.
          const importing = new Set(imported.map(({ id }) => id));
          if (current.messages.slice(base.messageCount).some(({ id }) => !importing.has(id)))
            throw new Error("Pi conversation received input while Terminal was open.");
          const saved = added.length
            ? await records.commit({
                id: sessionId,
                expectedRevision: current.revision,
                appendMessages: added,
              }, scope).catch((error: unknown) => {
                if ((error as { code?: string } | undefined)?.code !== "CONFLICT") throw error;
                return undefined;
              })
            : current;
          if (!saved) continue;
          const messages = restoreRecordMessages(saved.messages);
          await savePiChatBinding(directory, {
            ...binding,
            file,
            leaf: updated.leaf,
            history: historyKey(messages),
            count: messages.length,
          });
          base = await recordHistoryBase(saved.messages);
          leaf = updated.leaf;
          return;
        }
        throw new Error("Pi history is busy. Close Terminal and reopen the conversation.");
      });
      work = task.catch(() => {});
      return task;
    };
    return { directory, file, sync, release };
  } catch (error) {
    release();
    throw error;
  }
}
