import { realpath } from "node:fs/promises";
import { attachCodexUserImages } from "./protocols/codex-user-attachments";
import { codexHandoffRollout } from "./codex-rollout";
import { setTimeout as delay } from "node:timers/promises";
import { MANAGED_TERMINAL_BUSY, terminalHandoffError } from "@yomni/contracts";
import type {
  AgentLaunchApprovalMode, ChatMessage, ManagedTerminalAgentLaunch, ModelSelection, PluginContext, ServiceCallContext, TerminalAgentLaunch,
} from "@yomni/contracts";
import {
  conversationRecordsClient, matchesRecordHistory, recordHistoryBase, recordMessages, restoreRecordMessages,
} from "@yomni/plugin-sdk/conversation-records";
import { matchesNativeWorkspace, nativeWorkspaceKey } from "./native-workspace";
import { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { inheritedCodexSessionKeys } from "./adapters/codex-launch-environment";
import { matchesNativeHome, systemCodexHome } from "./native-session-home";
import { codexTerminalTokenEnv, startCodexTerminalServer } from "./adapters/codex-terminal-server";
import type { ConnectionService } from "./connection-service";
import type { CodexThreadLease } from "./codex-thread-ownership";
import { applyCodexTerminalModel, codexTerminalModelOptions } from "./codex-terminal-model";
import { codexTurnMessages, readCodexTranscript, repairCodexHistory, type CodexHistoryTurn } from "./protocols/codex-history-items";
import { CodexTurnIdentity, uniqueCodexTurns } from "./protocols/codex-turn-identity";
import {
  checkHistoryThread, retainTerminalTurn, terminalTurnPage, type CodexHistoryThread,
} from "./protocols/codex-thread-history";
import { withoutCodexPermissionOverrides } from "./adapters/codex-permissions";

type Thread = CodexHistoryThread & { path?: string; status: { type: string } };

class CodexTerminalBusyError extends Error {
  readonly code = MANAGED_TERMINAL_BUSY;

  constructor() {
    super("Wait for the Codex turn to finish before switching to Chat.");
  }
}

// This TUI connects to a private App Server. Codex rejects --no-daemon with
// --remote. Preserve the standalone launch preference and everything after --.
function remoteDefaults(args: readonly string[]) {
  const separator = args.indexOf("--");
  return args.filter((arg, index) =>
    arg !== "--no-daemon" || (separator >= 0 && index > separator),
  );
}

export async function prepareCodexTerminalHandoff(
  host: PluginContext,
  connections: ConnectionService,
  selection: ModelSelection,
  context: ServiceCallContext,
  lifetime: AbortSignal,
  executable: string,
  launch: TerminalAgentLaunch,
  defaults: readonly string[],
  mode: AgentLaunchApprovalMode,
): Promise<ManagedTerminalAgentLaunch> {
  const { sessionId, projectId } = context;
  const { recordsQuery: query, recordsWrite: write, workspaceContext } = host.services ?? {};
  if (!sessionId || !query || !write || !workspaceContext)
    throw terminalHandoffError("TERMINAL_SESSION", "Reopen this Codex conversation and retry.");
  const releaseChat = connections.acquireCodexConversation(sessionId, projectId);
  let lease: CodexThreadLease | undefined;
  const relinquish = () => {
    lease?.close();
    releaseChat();
  };
  const preparing = AbortSignal.any([context.signal, lifetime]);
  const scope = { sessionId, ...(projectId ? { projectId } : {}), signal: host.signal };
  const records = conversationRecordsClient({ query, write });
  let server: Awaited<ReturnType<typeof startCodexTerminalServer>> | undefined;
  let observeTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const record = await records.get({ id: sessionId }, scope);
    if (!record || record.projectId !== projectId)
      throw terminalHandoffError("TERMINAL_SESSION", "Reopen this Codex conversation and retry.");
    const workspace = await new ConversationWorkspaceClient(workspaceContext).context({ sessionId, ...(projectId ? { projectId } : {}) }, scope);
    const cwd = workspace.path;
    if (!cwd || isRemotePath(cwd))
      throw terminalHandoffError("TERMINAL_WORKSPACE", "Choose a local workspace for Codex Terminal.");
    const binding = await connections.store.loadConversationBinding(selection.profileId, sessionId, projectId) ??
      await connections.store.findLegacyConversationBinding(selection.profileId, new Set(record.messages.map(({ id }) => id)));
    if (binding?.nativeWorkspaceKey && !matchesNativeWorkspace(binding.nativeWorkspaceKey, cwd, workspace))
      throw terminalHandoffError("TERMINAL_WORKSPACE", "Open the original workspace before continuing in Terminal.");
    const checkpoint = binding && record.messages.findIndex(({ id }) => id === binding.lastMessageId);
    if (binding?.pending)
      throw terminalHandoffError("TERMINAL_PENDING", "Recover the pending Codex turn in Chat before switching.");
    if (record.messages.length) {
      if (checkpoint === undefined)
        throw terminalHandoffError("TERMINAL_UNLINKED", "Finish a turn with this Codex account in Chat before switching to Terminal.");
      if (checkpoint < 0)
        throw terminalHandoffError("TERMINAL_HISTORY", "The linked message is missing from this chat.");
      if (record.messages.slice(checkpoint + 1).some(({ role }) => role === "user"))
        throw terminalHandoffError("TERMINAL_UNSYNCED", "The terminal checkpoint predates the latest user input.");
    }
    const env = { ...process.env };
    for (const key of inheritedCodexSessionKeys(env)) delete env[key];
    for (const [key, value] of Object.entries(launch.env ?? {})) {
      if (value === null) delete env[key];
      else env[key] = value;
    }
    const nativeRoot = systemCodexHome(env);
    if (!matchesNativeHome(binding?.nativeRoot, nativeRoot))
      throw terminalHandoffError("TERMINAL_CONNECTION", "Reconnect the original Codex configuration before switching to Terminal.");
    const canonicalRoot = await realpath(nativeRoot).catch(() => nativeRoot);
    lease = connections.codexThreads.open(nativeRoot);
    if (binding) lease.claim(binding.threadId);
    const approval = binding?.codexApproval ?? await connections.terminalCodexApproval(context, mode);
    const windowsSandbox = await connections.codexWindowsSandbox();
    const startServer = () => startCodexTerminalServer(executable, cwd, env, preparing, approval, windowsSandbox);
    let currentServer = server = await startServer();
    await connections.codexSandbox?.ensure(env.CODEX_HOME, cwd, windowsSandbox, {
      ...context, signal: preparing,
    }, async (action, reload) => {
      if (reload) {
        await currentServer.close();
        currentServer = server = await startServer();
      }
      await action(currentServer);
    });
    const rpc = currentServer;
    const connection = await connections.store.get(selection.profileId);
    const options = codexTerminalModelOptions(connection, selection);
    let base = await recordHistoryBase(record.messages);
    let originalThreadId = binding?.threadId;
    let claimError: unknown;
    let closing = false;
    const loadedThreads = () => rpc.request<{ data: string[] }>("thread/loaded/list", { limit: 2 });
    const observe = async () => {
      if (closing || lifetime.aborted || originalThreadId) return;
      try {
        const { data } = await loadedThreads();
        if (closing || lifetime.aborted) return;
        if (data.length === 1 && data[0]) {
          originalThreadId = data[0];
          try { lease?.claim(originalThreadId); }
          catch (error) { claimError = error; }
        }
      } catch {
        return;
      }
      if (!closing && !originalThreadId) {
        observeTimer = setTimeout(() => void observe(), 300);
        observeTimer.unref();
      }
    };
    let synced = false;
    const syncOnce = async (interrupt: boolean) => {
      if (synced) return;
      if (claimError) throw claimError;
      // The TUI creates the first rollout. Its private server can only contain
      // sessions opened by this terminal, so there is no global-history guess.
      const loaded = await loadedThreads();
      if (!originalThreadId && loaded.data.length > 1)
        throw new Error("Return to the original Codex thread in Terminal before switching.");
      const threadId = originalThreadId ?? loaded.data[0];
      if (!threadId) { synced = true; return; }
      lease?.claim(threadId);
      // The TUI can be closed before it opens the bound thread (for example on
      // the sign-in screen). Load it into the private server before reading turns.
      if (binding && !loaded.data.includes(threadId)) {
        const { thread } = await rpc.request<{ thread: Thread }>("thread/resume", {
          threadId, cwd, excludeTurns: true,
        });
        if (thread.id !== threadId) throw new Error("The original Codex thread is unavailable.");
      }
      const readThread = async () => {
        const result = await rpc.request<{ thread: Thread }>("thread/read", { threadId, includeTurns: false });
        checkHistoryThread(result, threadId);
        return result;
      };
      let { thread: current } = await readThread();
      if (interrupt && current.status.type === "active") {
        const { data } = await terminalTurnPage(rpc, current, 1, undefined, true);
        const turn = data[0];
        if (turn?.status === "inProgress")
          await rpc.request("turn/interrupt", { threadId, turnId: turn.id });
      }
      // Codex can draw the final text before persisting the last turn.
      const deadline = Date.now() + (interrupt ? 5000 : 1600);
      while (current.status.type === "active" && Date.now() < deadline) {
        await delay(160, undefined, { signal: lifetime });
        ({ thread: current } = await readThread());
      }
      if (current.status.type === "active") throw new CodexTerminalBusyError();
      // The CLI reserves IDs in memory before it has anything to persist.
      const rollout = current.path
        ? await codexHandoffRollout(current.path, [nativeRoot, canonicalRoot])
          .catch(() => { throw terminalHandoffError("TERMINAL_HISTORY", "Check the original Codex history before continuing."); })
        : undefined;
      if (!binding && !rollout) {
        synced = true;
        return;
      }
      const turns: CodexHistoryTurn[] = [];
      const seenTurns = new Map<string, CodexHistoryTurn>();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      let seenCheckpoint = !binding?.lastTurnId;
      do {
        const page = await terminalTurnPage(rpc, current, 25, cursor);
        for (const turn of page.data) {
          if (turn.status === "inProgress") throw new CodexTerminalBusyError();
          if (turn.id === binding?.lastTurnId) { seenCheckpoint = true; break; }
          if (retainTerminalTurn(seenTurns, turn)) turns.push(turn);
        }
        cursor = page.nextCursor ?? undefined;
        if (cursor && !(seenCheckpoint && binding?.lastTurnId)) {
          if (cursors.has(cursor)) throw new Error("The Codex conversation history is incomplete.");
          cursors.add(cursor);
        }
      } while (cursor && !(seenCheckpoint && binding?.lastTurnId));
      if (!seenCheckpoint) throw new Error("The Codex conversation history is incomplete.");
      // If Codex supplied a path, a missing file is not evidence of an
      // empty history. In particular do not import a same-ID thread elsewhere.
      if (current.path && !rollout)
        throw terminalHandoffError("TERMINAL_HISTORY", "Check the original Codex history before continuing.");
      const log = rollout ? await readCodexTranscript(rollout, threadId, lifetime) : undefined;
      if (log && !log.identityVerified)
        throw terminalHandoffError("TERMINAL_HISTORY", "The original Codex thread changed before handoff.");
      const history = log?.turns ?? new Map<string, ChatMessage[]>();
      const latest = await records.get({ id: sessionId }, scope);
      if (!latest || latest.projectId !== projectId || !await matchesRecordHistory(base, latest.messages))
        throw new Error("The Codex conversation changed while Terminal was open.");
      // Match native tool evidence before assigning conversation-wide IDs.
      // Only seed with the pre-handoff prefix: a retry after a binding write
      // failure must reproduce the already committed suffix exactly.
      const prior = restoreRecordMessages(latest.messages.slice(0, base.messageCount));
      const incoming = turns.reverse().map(turn => ({
        turn, rows: codexTurnMessages(turn, history.get(turn.id), true),
      }));
      const repair = incoming.some(({ rows }) => rows.some(row => !row.runInterruption)) || !binding?.historyHash
        ? repairCodexHistory(sessionId, prior, uniqueCodexTurns(history))
        : undefined;
      const ids = new CodexTurnIdentity(repair ?? prior);
      const transcript = incoming.flatMap(({ turn, rows }) => ids.append(turn.id, rows));
      const checkpointMessage = transcript.filter((message) => !message.runInterruption).at(-1);
      const imported = new Set(transcript.map(({ id }) => id));
      if (latest.messages.slice(base.messageCount).some(({ id }) => !imported.has(id)))
        throw new Error("The Codex conversation received other input while Terminal was open.");
      const saved = new Set(latest.messages.map(({ id }) => id));
      // A retry after saving the record but losing the binding reply must
      // not upload the same image into a second attachment.
      const appendMessages = recordMessages(await attachCodexUserImages(
        transcript.filter(({ id }) => !saved.has(id)), host, scope, connections.diagnostic,
      ));
      if (repair) {
        const committed = await records.commit({ id: sessionId, expectedRevision: latest.revision,
          messages: [...recordMessages(repair), ...latest.messages.slice(base.messageCount), ...appendMessages],
        }, scope);
        base = await recordHistoryBase(committed.messages.slice(0, repair.length));
      }
      else if (appendMessages.length) await records.commit({ id: sessionId, expectedRevision: latest.revision, appendMessages }, scope);
      if (checkpointMessage) await connections.store.saveConversationBinding(selection.profileId, sessionId, projectId, {
        nativeRoot, nativeWorkspaceKey: nativeWorkspaceKey(cwd, workspace.source),
        threadId, lastMessageId: checkpointMessage.id, lastTurnId: turns.at(-1)!.id, requireSameThread: true, codexApproval: approval,
      });
      synced = true;
    };
    let syncing: Promise<void> | undefined;
    const sync = (interrupt = false) => syncing ??= syncOnce(interrupt).catch((error: unknown) => {
      syncing = undefined;
      throw error;
    });
    let cleanup: Promise<void> | undefined;
    const release = () => {
      closing = true;
      clearTimeout(observeTimer);
      return cleanup ??= sync().finally(() => rpc.close()).finally(relinquish);
    };
    preparing.throwIfAborted();
    void observe();
    return {
      ...launch,
      args: [...launch.args, "--remote", rpc.endpoint, "--remote-auth-token-env", codexTerminalTokenEnv,
        ...(binding ? ["resume", binding.threadId] : []),
        // The private App Server owns permissions. Codex rejects CLI permission
        // overrides when its TUI is resuming a thread on an App Server.
        ...withoutCodexPermissionOverrides(applyCodexTerminalModel(remoteDefaults(defaults), options))],
      env: { ...launch.env, [codexTerminalTokenEnv]: rpc.token },
      signal: lifetime,
      async requestFinish(options) {
        await sync(options?.interrupt);
        return true as const;
      },
      release,
    };
  } catch (error) {
    try { await server?.close(); }
    finally { relinquish(); }
    throw error;
  }
}
