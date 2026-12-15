import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { PluginContext, ServiceCallContext } from "@yomni/contracts";
import { terminalHandoffError } from "@yomni/contracts";
import {
  conversationRecordsClient,
  matchesRecordHistory,
  recordHistoryBase,
  recordMessages,
  restoreRecordMessages,
} from "@yomni/plugin-sdk/conversation-records";
import { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { fromNative, historyKey } from "./native-messages";
import type { PiPackageStore } from "./package-store";
import { InvalidPiReceipt, piTurnReceipt } from "./turn-receipt";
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
    throw terminalHandoffError("TERMINAL_SESSION", "The Pi conversation is unavailable. Reopen it and retry.");
  const release = await packages.acquire(sessionId);
  try {
    const scope = { sessionId, ...(projectId ? { projectId } : {}), signal: host.signal };
    const records = conversationRecordsClient({ query, write });
    const record = await records.get({ id: sessionId }, scope);
    const directory = piConversationDirectory(storage, sessionId);
    if (!record || record.projectId !== projectId)
      throw terminalHandoffError("TERMINAL_SESSION", "The Pi conversation is unavailable. Reopen it and retry.");
    let binding = await readPiChatBinding(directory);
    const receipt = await piTurnReceipt(directory, binding).catch((error: unknown) => {
      if (error instanceof InvalidPiReceipt) return undefined;
      throw error;
    });
    if (!receipt || receipt.uncertainInput !== undefined)
      throw terminalHandoffError("TERMINAL_PENDING", "Recover the interrupted Pi turn in Chat before switching.");
    const history = historyKey(restoreRecordMessages(record.messages));
    if (!binding && !record.messages.length) {
      const service = host.services?.workspaceContext;
      if (!service) throw new Error("The Pi workspace is unavailable.");
      const context = { sessionId, ...(projectId ? { projectId } : {}) };
      const { path } = await new ConversationWorkspaceClient(service).context(context, scope);
      if (!path || isRemotePath(path)) throw terminalHandoffError("TERMINAL_WORKSPACE", "Choose a local workspace for Pi Terminal.");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const native = PiSessionFile.create(path, directory);
      binding = { file: native.file, cwd: native.cwd, history, leaf: native.leaf, branchHash: native.branchHash(), count: 0 };
      await savePiChatBinding(directory, binding);
    }
    if (!binding || history !== binding.history)
      throw terminalHandoffError(binding ? "TERMINAL_HISTORY" : "TERMINAL_UNLINKED", "Finish a turn in Pi Chat before switching to Terminal.");
    const initialBinding = binding;

    // Only resume a file owned by this conversation's Pi storage.
    const root = await realpath(directory);
    const file = await realpath(binding.adopted ? binding.file : join(root, basename(binding.file)));
    if (!binding.adopted && dirname(file) !== root)
      throw terminalHandoffError("TERMINAL_HISTORY", "Pi conversation session has moved. Reopen it in Chat and retry.");
    const native = PiSessionFile.open(file);
    let branchHash = native.branchHash();
    if (native.cwd !== binding.cwd || (binding.leaf !== undefined && native.leaf !== binding.leaf) ||
        (binding.branchHash && branchHash !== binding.branchHash))
      throw terminalHandoffError("TERMINAL_HISTORY", "Pi conversation history changed. Reopen it in Chat and retry.");
    let leaf = native.leaf;
    let base = await recordHistoryBase(record.messages);
    let work = Promise.resolve();
    const sync = () => {
      const task = work.then(async () => {
        const updated = PiSessionFile.open(file);
        if (updated.branchHash(leaf) !== branchHash)
          throw terminalHandoffError("TERMINAL_HISTORY", "Pi conversation history changed. Reopen it in Chat and retry.");
        if (updated.leaf === leaf) return;
        const nextHash = updated.branchHash();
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
            ...initialBinding,
            file,
            leaf: updated.leaf,
            branchHash: nextHash,
            history: historyKey(messages),
            count: messages.length,
          });
          base = await recordHistoryBase(saved.messages);
          leaf = updated.leaf;
          branchHash = nextHash;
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
