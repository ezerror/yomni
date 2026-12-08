import { stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type {
  AgentLaunchApprovalMode, ChatMessage, ManagedTerminalAgentLaunch, ModelSelection, PluginContext, ServiceCallContext, TerminalAgentLaunch,
} from "@yomni/contracts";
import {
  conversationRecordsClient, matchesRecordHistory, recordHistoryBase, recordMessages,
} from "@yomni/plugin-sdk/conversation-records";
import { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { inheritedCodexSessionKeys } from "./adapters/codex-launch-environment";
import { codexTerminalTokenEnv, startCodexTerminalServer } from "./adapters/codex-terminal-server";
import type { ConnectionService } from "./connection-service";
import { applyCodexTerminalModel, codexTerminalModelOptions } from "./codex-terminal-model";
import { codexTool } from "./protocols/tool-events";
import { withoutCodexPermissionOverrides } from "./adapters/codex-permissions";

type Thread = { id: string; path?: string; status: { type: string } };
type TurnItem = {
  id: string;
  type: string;
  text?: string;
  phase?: "commentary" | "final_answer";
  content?: { type: string; text?: string }[];
};
type Turn = { id: string; status: string; items: TurnItem[]; startedAt?: number };

function messagesFromTurn(turn: Turn): ChatMessage[] {
  const createdAt = new Date(turn.startedAt ? turn.startedAt * 1000 : Date.now()).toISOString();
  return turn.items.flatMap((item): ChatMessage[] => {
    const id = `codex-${item.id}`;
    if (item.type === "userMessage") {
      const content = item.content?.map((part) => part.type === "text" ? part.text : undefined)
        .filter(Boolean).join("\n");
      return content ? [{ id, role: "user", content, createdAt }] : [];
    }
    if (item.type === "agentMessage" && item.text)
      return [{ id, role: "assistant", content: item.text, createdAt, ...(item.phase ? { phase: item.phase } : {}) }];
    const tool = codexTool("item/completed", { item });
    if (!tool) return [];
    return [
      { id, createdAt, role: "assistant", content: "", toolCalls: [{
        id: tool.id, name: tool.name, input: tool.input,
        ...(tool.executionOrigin ? { executionOrigin: tool.executionOrigin } : {}),
      }] },
      { id: `${id}-result`, createdAt, role: "tool", content: tool.output ?? "", toolCallId: tool.id,
        outcome: tool.status === "failed" ? "failed" : "completed",
        ...(tool.commandOutcome ? { commandOutcome: tool.commandOutcome } : {}) },
    ];
  });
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
  if (!sessionId || !query || !write || !workspaceContext) throw new Error("Reopen this Codex conversation and retry.");
  const relinquish = connections.acquireCodexConversation(sessionId);
  const preparing = AbortSignal.any([context.signal, lifetime]);
  const scope = { sessionId, ...(projectId ? { projectId } : {}), signal: host.signal };
  const records = conversationRecordsClient({ query, write });
  let server: Awaited<ReturnType<typeof startCodexTerminalServer>> | undefined;
  let observeTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const record = await records.get({ id: sessionId }, scope);
    if (!record || record.projectId !== projectId) throw new Error("Reopen this Codex conversation and retry.");
    const { path: cwd } = await new ConversationWorkspaceClient(workspaceContext).context({ sessionId, ...(projectId ? { projectId } : {}) }, scope);
    if (!cwd || isRemotePath(cwd)) throw new Error("Choose a local workspace for Codex Terminal.");
    const binding = await connections.store.loadConversationBinding(selection.profileId, sessionId, projectId) ??
      await connections.store.findLegacyConversationBinding(selection.profileId, new Set(record.messages.map(({ id }) => id)));
    const checkpoint = binding && record.messages.findIndex(({ id }) => id === binding.lastMessageId);
    if (binding?.pending || (record.messages.length && (checkpoint === undefined || checkpoint < 0 ||
        record.messages.slice(checkpoint + 1).some(({ role }) => role === "user"))))
      throw new Error("Finish a turn with this Codex account in Chat before switching to Terminal.");
    const env = { ...process.env };
    for (const key of inheritedCodexSessionKeys(env)) delete env[key];
    for (const [key, value] of Object.entries(launch.env ?? {})) {
      if (value === null) delete env[key];
      else env[key] = value;
    }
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
    const base = await recordHistoryBase(record.messages);
    let originalThreadId = binding?.threadId;
    let closing = false;
    const loadedThreads = () => rpc.request<{ data: string[] }>("thread/loaded/list", { limit: 2 });
    const observe = async () => {
      if (closing || lifetime.aborted || originalThreadId) return;
      try {
        const { data } = await loadedThreads();
        if (data.length === 1) originalThreadId = data[0];
      } catch {
        return;
      }
      if (!closing && !originalThreadId) {
        observeTimer = setTimeout(() => void observe(), 300);
        observeTimer.unref();
      }
    };
    let synced = false;
    const sync = async () => {
      if (synced) return;
      // The TUI creates the first rollout. Its private server can only contain
      // sessions opened by this terminal, so there is no global-history guess.
      const loaded = await loadedThreads();
      if (!originalThreadId && loaded.data.length > 1)
        throw new Error("Return to the original Codex thread in Terminal before switching.");
      const threadId = originalThreadId ?? loaded.data[0];
      if (!threadId) { synced = true; return; }
      // The TUI can be closed before it opens the bound thread (for example on
      // the sign-in screen). Load it into the private server before reading turns.
      if (binding && !loaded.data.includes(threadId)) {
        const { thread } = await rpc.request<{ thread: Thread }>("thread/resume", {
          threadId, cwd, excludeTurns: true,
        });
        if (thread.id !== threadId) throw new Error("The original Codex thread is unavailable.");
      }
      const readThread = () => rpc.request<{ thread: Thread }>("thread/read", { threadId, includeTurns: false });
      let { thread: current } = await readThread();
      // Codex can draw the final text before persisting the last turn.
      const deadline = Date.now() + 1600;
      while (current.status.type === "active" && Date.now() < deadline) {
        await delay(160, undefined, { signal: lifetime });
        ({ thread: current } = await readThread());
      }
      if (current.status.type === "active") throw new Error("Wait for the Codex turn to finish before switching to Chat.");
      // The CLI reserves IDs in memory before it has anything to persist.
      if (!binding && !(await stat(current.path ?? "").catch(() => undefined))?.isFile()) {
        synced = true;
        return;
      }
      const turns: Turn[] = [];
      let cursor: string | undefined;
      let seenCheckpoint = !binding?.lastTurnId;
      do {
        const page = await rpc.request<{ data: Turn[]; nextCursor?: string }>("thread/turns/list", {
          threadId, sortDirection: "desc", itemsView: "full", limit: 25, ...(cursor ? { cursor } : {}),
        });
        for (const turn of page.data) {
          if (turn.id === binding?.lastTurnId) { seenCheckpoint = true; break; }
          if (turn.status === "inProgress") throw new Error("Wait for the Codex turn to finish before switching to Chat.");
          turns.push(turn);
        }
        cursor = page.nextCursor;
      } while (cursor && !(seenCheckpoint && binding?.lastTurnId));
      if (!seenCheckpoint) throw new Error("The Codex conversation history is incomplete.");
      const messages = recordMessages(turns.reverse().flatMap(messagesFromTurn));
      if (!turns.length || !messages.length) { synced = true; return; }
      const latest = await records.get({ id: sessionId }, scope);
      if (!latest || latest.projectId !== projectId || !await matchesRecordHistory(base, latest.messages))
        throw new Error("The Codex conversation changed while Terminal was open.");
      const imported = new Set(messages.map(({ id }) => id));
      if (latest.messages.slice(base.messageCount).some(({ id }) => !imported.has(id)))
        throw new Error("The Codex conversation received other input while Terminal was open.");
      const saved = new Set(latest.messages.map(({ id }) => id));
      const appendMessages = messages.filter(({ id }) => !saved.has(id));
      if (appendMessages.length) await records.commit({ id: sessionId, expectedRevision: latest.revision, appendMessages }, scope);
      await connections.store.saveConversationBinding(selection.profileId, sessionId, projectId, {
        threadId, lastMessageId: messages.at(-1)!.id, lastTurnId: turns.at(-1)!.id, requireSameThread: true, codexApproval: approval,
      });
      synced = true;
    };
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
        ...withoutCodexPermissionOverrides(applyCodexTerminalModel(defaults, options))],
      env: { ...launch.env, [codexTerminalTokenEnv]: rpc.token },
      signal: lifetime,
      requestFinish: async (): Promise<true> => { await sync(); return true; },
      release,
    };
  } catch (error) {
    try { await server?.close(); }
    finally { relinquish(); }
    throw error;
  }
}
