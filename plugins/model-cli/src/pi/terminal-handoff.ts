import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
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
import { historyKey } from "./native-messages";
import { piHistoryMessages } from "./history-adoption";
import type { PiPackageStore } from "./package-store";
import type { PiOwner } from "./owner";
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
  return openPiLink(host, context, packages, storage);
}

type PiContext = Pick<ServiceCallContext, "sessionId" | "projectId" | "signal">;

export async function catchUpPiHistory(
  host: PluginContext, pi: PiOwner, context: PiContext, path: string,
) {
  const link = await openPiLink(host, context, pi.packages, pi.storage, path);
  try {
    await link.sync();
  } finally {
    link.release();
  }
}

async function openPiLink(
  host: PluginContext, context: PiContext, packages: PiPackageStore, storage: string,
  historyPath?: string,
) {
  const { sessionId, projectId } = context;
  const { recordsQuery: query, recordsWrite: write } = host.services ?? {};
  if (!sessionId || !query || !write)
    throw terminalHandoffError("TERMINAL_SESSION", "The Pi conversation is unavailable. Reopen it and retry.");
  const release = await packages.acquire(sessionId);
  try {
    // The terminal outlives its launch request. A history action owns only one sync.
    const signal = historyPath ? AbortSignal.any([host.signal, context.signal]) : host.signal;
    signal.throwIfAborted();
    const scope = { sessionId, ...(projectId ? { projectId } : {}), signal };
    const records = conversationRecordsClient({ query, write });
    const record = await records.get({ id: sessionId }, scope);
    const directory = piConversationDirectory(storage, sessionId);
    if (!record || record.deletedAt || record.projectId !== projectId)
      throw terminalHandoffError("TERMINAL_SESSION", "The Pi conversation is unavailable. Reopen it and retry.");
    let binding = await readPiChatBinding(directory);
    const receipt = await piTurnReceipt(directory, binding).catch((error: unknown) => {
      if (error instanceof InvalidPiReceipt) return undefined;
      throw error;
    });
    if (!receipt || receipt.uncertainInput !== undefined)
      throw terminalHandoffError("TERMINAL_PENDING", "Recover the interrupted Pi turn in Chat before switching.");
    const prefix = historyPath && binding?.count !== undefined
      ? record.messages.slice(0, binding.count) : record.messages;
    const history = historyKey(restoreRecordMessages(prefix));
    if (!historyPath && !binding && !record.messages.length) {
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
    if (!binding || history !== binding.history || (historyPath && binding.count !== undefined && prefix.length !== binding.count))
      throw terminalHandoffError(binding ? "TERMINAL_HISTORY" : "TERMINAL_UNLINKED", "Finish a turn in Pi Chat before switching to Terminal.");
    const initialBinding = binding;

    // Only resume a file owned by this conversation's Pi storage.
    const root = await realpath(directory);
    const file = await realpath(binding.adopted ? binding.file : join(root, basename(binding.file)));
    if (historyPath && relative(file, await realpath(historyPath)))
      throw new Error("The selected Pi session changed. Refresh history.");
    if (!binding.adopted && dirname(file) !== root)
      throw terminalHandoffError("TERMINAL_HISTORY", "Pi conversation session has moved. Reopen it in Chat and retry.");
    const native = PiSessionFile.open(file);
    // Only the history action may reconcile a file that advanced while closed.
    let leaf = historyPath && binding.leaf !== undefined ? binding.leaf : native.leaf;
    if (historyPath && !binding.branchHash && leaf !== native.leaf) {
      const previous = piHistoryMessages(native.branch(leaf));
      if (!binding.adopted || !previous.length || previous.length !== prefix.length ||
          previous.some((message, index) => message.id !== prefix[index]?.id) || historyKey(previous) !== history)
        throw new Error("The previous Pi branch could not be verified. Refresh history.");
    }
    let branchHash = native.branchHash(leaf);
    if (native.cwd !== binding.cwd || (binding.leaf !== undefined && leaf !== binding.leaf) ||
        (binding.branchHash && branchHash !== binding.branchHash))
      throw terminalHandoffError("TERMINAL_HISTORY", "Pi conversation history changed. Reopen it in Chat and retry.");
    let base = await recordHistoryBase(prefix);
    let work = Promise.resolve();
    const sync = () => {
      const task = work.then(async () => {
        signal.throwIfAborted();
        const updated = historyPath ? native : PiSessionFile.open(file);
        if (updated.branchHash(leaf) !== branchHash)
          throw terminalHandoffError("TERMINAL_HISTORY", "Pi conversation history changed. Reopen it in Chat and retry.");
        if (updated.leaf === leaf) return;
        const nextHash = updated.branchHash();
        const imported = recordMessages(piHistoryMessages(updated.entriesAfter(leaf)));
        for (let attempt = 0; attempt < 4; attempt++) {
          const current = await records.get({ id: sessionId }, scope);
          if (!current || current.deletedAt || current.projectId !== projectId || !await matchesRecordHistory(base, current.messages))
            throw new Error("Pi conversation history changed while Terminal was open.");
          const byId = new Map(current.messages.slice(0, base.messageCount).map(message => [message.id, message]));
          const incoming = imported.filter(message => {
            const known = byId.get(message.id);
            if (!known) return true;
            if (historyKey(restoreRecordMessages([known])) !== historyKey(restoreRecordMessages([message])))
              throw new Error("A previously imported Pi message changed. Refresh history.");
            return false;
          });
          // The transcript commit can succeed before the binding write fails.
          // Accept only an exact prefix of this import, including native IDs.
          const committed = current.messages.slice(base.messageCount);
          if (committed.some(({ id }, index) => incoming[index]?.id !== id) ||
              historyKey(restoreRecordMessages(committed)) !==
                historyKey(restoreRecordMessages(incoming.slice(0, committed.length))))
            throw new Error("Pi conversation received input while Terminal was open.");
          const added = incoming.slice(committed.length);
          signal.throwIfAborted();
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
