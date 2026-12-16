import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { PluginCommandExecution, PluginUiRenderer } from "@yomni/contracts";
import type {
  AgentSessionHistoryAction, AgentSessionHistoryPage, AgentSessionHistoryPresentation,
  AgentSessionHistoryQuery,
} from "@yomni/contracts/model-cli";
import { AGENT_SESSION_HISTORY_PANEL } from "@yomni/contracts/model-cli";
import type { HistoryRecord } from "./session-history";
import type { HistoryDetails, MessageCursor } from "./session-history-page";
import { SessionHistory, type HistoryActionResult, type HistoryChatSource, type HistoryContext, type HistoryWorkspace } from "./session-history-service";

const queryInput = z.object({
  scope: z.enum(["workspace", "project", "all"]).optional(),
  text: z.string().max(240).optional(),
  agents: z.array(z.string().max(40)).max(40).optional(),
  hideEmpty: z.boolean().optional(),
  sort: z.enum(["updated", "created", "relevance"]).optional(),
}).strict();
const rowActions = ["continue", "jump-workspace", "resume", "fork-terminal", "copy-command", "copy-id", "copy-path", "open-log", "reveal-log", "open-workspace", "resume-chat", "handoff", "delete"] as const;
const rowActionInput = z.object({ key: z.string().max(100), action: z.enum(rowActions), modelId: z.string().max(600).optional() }).strict();
const readActions = ["refresh", "query", "more", "details", "subagent-details", "close-details", "message-page", "prompt-chunk"];
const messageInput = z.object({ key: z.string().min(1).max(100), version: z.string().uuid() });
const position = z.number().int().nonnegative().safe();
const pageInput = z.union([
  messageInput.extend({ before: position }).strict(),
  messageInput.extend({ after: position }).strict(),
]);
const promptInput = messageInput.extend({ offset: position }).strict();
type PanelDetails = Omit<HistoryDetails, "window"> & Partial<Pick<HistoryDetails, "window">>;

export type HistoryPanelEffect = { token: number } & (
  { text: string } | { log: string; truncated: boolean } |
  { conversationId: string; projectId?: string }
);
export type HistoryPanelView = AgentSessionHistoryPage & {
  details?: PanelDetails;
  subagent?: PanelDetails;
  promptChunk?: ReturnType<SessionHistory["promptChunk"]>;
  effect?: HistoryPanelEffect;
  failed?: boolean;
  loading?: boolean;
  localWorkspace: boolean;
};

const defaultQuery = { scope: "workspace", hideEmpty: false, sort: "updated" } as const;

type State = {
  published?: Pick<HistoryContext, "projectId" | "workspacePath" | "workspaces">;
  query: AgentSessionHistoryQuery;
  pages: number;
  selected?: string;
  following?: { key: string; stop(): void };
  selectedSubagent?: string;
  parentPage?: MessageCursor;
  childPage?: MessageCursor;
  copy?: z.infer<typeof promptInput>;
  effect?: HistoryPanelEffect;
  refresh?: boolean;
  pending?: Promise<void>;
  scanFailed?: boolean;
  scope?: { projectId?: string | undefined; workspacePath?: string | undefined; promise: Promise<HistoryContext> };
};

export function sessionHistoryPanel(history: SessionHistory, ports: {
  background?: { signal: AbortSignal; invalidate: () => void };
  workspaces: (context: HistoryContext, command?: PluginCommandExecution["command"]) => Promise<readonly HistoryWorkspace[]>;
  prepareTerminal: (result: HistoryActionResult, context: HistoryContext, fork: boolean) => Promise<{ conversationId: string; projectId: string }>;
  jumpWorkspace?: (workspace: HistoryWorkspace, context: HistoryContext) => Promise<string>;
  queuePresentation?: (presentation: AgentSessionHistoryPresentation, conversationId: string, projectId: string) => void;
  canNavigate?: boolean;
  reveal: (path: string, context: HistoryContext) => Promise<void>;
  openWorkspace: (path: string, context: HistoryContext) => Promise<void>;
  chatSources?: (signal: AbortSignal) => Promise<readonly HistoryChatSource[] | undefined>;
  canBindWorkspace?: boolean;
  findChat?: (record: HistoryRecord, projectId: string, signal: AbortSignal) => Promise<string | undefined>;
  openChat?: (record: HistoryRecord, resume: boolean, context: HistoryContext, modelId?: string) => Promise<string>;
}): PluginUiRenderer {
  const views = new Map<string, State>();
  const follow = (state: State, details?: PanelDetails) => {
    const page = details?.window;
    const key = ports.background && !ports.background.signal.aborted && page && page.end === page.total
      ? details?.entry.key : undefined;
    if (key === state.following?.key) return;
    state.following?.stop();
    delete state.following;
    if (key) {
      const stop = history.followLatest(key);
      if (stop) state.following = { key, stop };
    }
  };
  const discard = (key: string) => {
    views.get(key)?.following?.stop();
    views.delete(key);
  };
  ports.background?.signal.addEventListener("abort", () => {
    for (const key of views.keys()) discard(key);
  }, { once: true });
  let token = 0;
  const resolveScope = async (state: State, context: HistoryContext, command?: PluginCommandExecution["command"]): Promise<HistoryContext> => {
    // Panel actions have no command port. Only carry the displayed catalogue into
    // the same mount and workspace. Never retain an execution, signal or grants.
    const snapshot = state.published;
    const reuse = snapshot && snapshot.projectId === context.projectId && snapshot.workspacePath === context.workspacePath;
    const [workspaces, chatSources] = await Promise.all([
      ports.workspaces(reuse && snapshot.workspaces ? { ...context, workspaces: snapshot.workspaces } : context, command),
      ports.chatSources?.(context.signal),
    ]);
    return { ...context, workspaces, canBindWorkspace: ports.canBindWorkspace === true, canNavigate: ports.canNavigate === true, ...(chatSources ? { chatSources } : {}) };
  };
  const stateKey = (request: Parameters<PluginUiRenderer["render"]>[0], context: HistoryContext) =>
    request.mountId ?? JSON.stringify([context.projectId, context.workspacePath, request.sessionId, request.resource]);
  const stateFor = (key: string) => {
    const saved = views.get(key);
    if (saved) return saved;
    const state: State = { query: defaultQuery, pages: 1 };
    if (views.size >= 64) discard(views.keys().next().value!);
    views.set(key, state);
    return state;
  };
  return {
    id: AGENT_SESSION_HISTORY_PANEL,
    scope: "project",
    restoreVersion: 1,
    frontend: "history",
    launcher: {
      title: "Agent Session History", icon: "history", defaultRegion: "right", defaultOrder: 100,
      locales: { zh: { title: "代理会话历史" } },
    },
    requiredPermissions: ["yomni.model-cli.session-history.read"],
    actions: [...readActions, "session-action"],
    readOnlyActions: readActions,
    actionLimits: { timeoutMs: 120_000, maxValueChars: 4096 },
    async act(action, context, request) {
      const state = stateFor(stateKey(request, context));
      delete state.effect;
      delete state.copy;
      if (action.id === "message-page") {
        const { key, ...cursor } = pageInput.parse(JSON.parse(action.value ?? "{}"));
        if (state.selected && key === state.selected) state.parentPage = cursor;
        else if (state.selected && key === state.selectedSubagent) state.childPage = cursor;
        else throw new Error("Session is no longer selected");
        follow(state);
        return;
      }
      if (action.id === "prompt-chunk") {
        const copy = promptInput.parse(JSON.parse(action.value ?? "{}"));
        if (copy.key !== state.selected) throw new Error("Session is no longer selected");
        state.copy = copy;
        return;
      }
      if (action.id === "more") { state.pages++; return; }
      if (action.id === "refresh") {
        state.refresh = true;
        delete state.scanFailed;
        delete state.scope;
        delete state.published;
        return;
      }
      if (action.id === "details") {
        const key = z.string().max(100).parse(action.value);
        history.details(key, context);
        follow(state);
        state.selected = key;
        delete state.parentPage;
        delete state.childPage;
        delete state.selectedSubagent;
        return;
      }
      if (action.id === "subagent-details" && state.selected) {
        const key = z.string().max(100).parse(action.value);
        if (!history.details(state.selected).subagents.some((item) => item.key === key))
          throw new Error("Subagent session is unavailable");
        follow(state);
        delete state.childPage;
        if (key === state.selectedSubagent) delete state.selectedSubagent;
        else state.selectedSubagent = key;
        return;
      }
      if (action.id === "close-details") { follow(state); delete state.selected; delete state.selectedSubagent; return; }
      if (action.id === "query") {
        const parsed = queryInput.parse(JSON.parse(action.value ?? "{}"));
        const query: AgentSessionHistoryQuery = {
          scope: parsed.scope ?? defaultQuery.scope,
          hideEmpty: parsed.hideEmpty ?? defaultQuery.hideEmpty,
          sort: parsed.sort ?? defaultQuery.sort,
          ...(parsed.agents ? { agents: parsed.agents } : {}),
          ...(parsed.text ? { text: parsed.text } : {}),
        };
        if (!state.scanFailed && isDeepStrictEqual(query, state.query)) return;
        state.query = query;
        state.pages = 1;
        follow(state);
        delete state.scanFailed;
        delete state.selected;
        delete state.selectedSubagent;
        return;
      }
      const input = rowActionInput.parse(JSON.parse(action.value ?? "{}"));
      const resolved = await resolveScope(state, context);
      const result = await history.perform(input.key, input.action satisfies AgentSessionHistoryAction, resolved);
      const targetProject = result.conversationWorkspace?.projectId ?? context.projectId;
      const openConversation = (conversationId: string, projectId = targetProject, chat = false) => {
        if (chat && projectId) ports.queuePresentation?.({ mode: "chat" }, conversationId, projectId);
        state.effect = {
          token: ++token, conversationId,
          ...(projectId && projectId !== context.projectId ? { projectId } : {}),
        };
      };
      if (input.action === "continue" && result.existingChat) {
        const { record, projectId } = result.existingChat;
        const id = await ports.findChat?.(record, projectId, context.signal);
        if (id) { openConversation(id, projectId, true); return; }
      }
      if (result.jumpWorkspace) {
        const id = await ports.jumpWorkspace?.(result.jumpWorkspace, resolved);
        if (!id) throw new Error("The original workspace could not be opened.");
        openConversation(id, result.jumpWorkspace.projectId);
        return;
      }
      if (result.launch) {
        const { conversationId, projectId } = await ports.prepareTerminal(result, resolved, input.action === "fork-terminal");
        openConversation(conversationId, projectId);
      }
      if (result.text) state.effect = { token: ++token, text: result.text };
      if (result.log !== undefined) state.effect = { token: ++token, log: result.log, truncated: result.truncated ?? false };
      if (result.reveal) await ports.reveal(result.reveal, context);
      if (result.workspace) await ports.openWorkspace(result.workspace, context);
      if (result.conversation && ports.openChat)
        openConversation(await ports.openChat(result.conversation, input.action !== "handoff", {
          ...resolved, projectId: targetProject,
        }, input.action === "handoff" ? input.modelId : undefined), targetProject, input.action !== "handoff");
      else if (result.conversation) throw new Error("Open the original workspace before resuming in chat.");
      if (input.action === "delete") { follow(state); delete state.selected; }
    },
    unmount(request, context) { discard(stateKey(request, context)); },
    async render(request, context, execution) {
      const state = stateFor(stateKey(request, context));
      const title = request.locale.startsWith("zh") ? "代理会话历史" : "Agent Session History";
      const localWorkspace = isAbsolute(context.workspacePath ?? "");
      let data: HistoryPanelView;
      try {
        const background = ports.background;
        const refresh = state.refresh === true;
        const command = request.action && readActions.includes(request.action.id) &&
          request.action.id !== "refresh" && state.published?.projectId === context.projectId &&
          state.published?.workspacePath === context.workspacePath && state.published?.workspaces
          ? undefined : execution?.command;
        delete state.refresh;
        const pending = state.scanFailed ? undefined : history.refresh(
          { ...context, signal: background?.signal ?? context.signal }, state.query.agents, refresh,
        );
        if (background && pending && state.pending !== pending) {
          state.pending = pending;
          void pending.then(() => {
            if (state.pending === pending) delete state.pending;
          }, () => {
            if (state.pending !== pending || background.signal.aborted) return;
            delete state.pending;
            state.scanFailed = true;
            background.invalidate();
          });
        }
        if (!pending) delete state.pending;
        let scoped: HistoryContext;
        if (background && pending) {
          if (!state.scope || state.scope.projectId !== context.projectId || state.scope.workspacePath !== context.workspacePath) {
            const promise = resolveScope(state, { ...context, signal: background.signal }, command);
            state.scope = { projectId: context.projectId, workspacePath: context.workspacePath, promise };
          }
          const scope = state.scope;
          try {
            scoped = { ...await scope.promise, signal: context.signal };
          } catch (error) {
            if (state.scope === scope) delete state.scope;
            throw error;
          }
        } else {
          delete state.scope;
          [scoped] = await Promise.all([resolveScope(state, context, command), pending]);
        }
        context.signal.throwIfAborted();
        const page = history.page(state.query, scoped, state.pages * 50);
        if (scoped.workspaces) state.published = { projectId: context.projectId, workspacePath: context.workspacePath, workspaces: scoped.workspaces };
        data = { ...page, localWorkspace,
          ...(background && pending && state.pending === pending ? { loading: true } : {}),
          ...(state.scanFailed ? { failed: true } : {}),
        };
        if (state.selected) {
          try {
            data.details = history.details(state.selected, scoped, state.parentPage);
            if (state.selectedSubagent && data.details.subagents.some((entry) => entry.key === state.selectedSubagent))
              data.subagent = history.details(state.selectedSubagent, scoped, state.childPage);
          }
          catch { delete state.selected; }
          const copy = state.copy;
          if (copy && copy.key === state.selected && data.details?.window?.version === copy.version) {
            data.promptChunk = history.promptChunk(copy.key, copy.version, copy.offset);
            delete state.copy;
          }
        }
        if (state.effect) data.effect = state.effect;
      } catch {
        context.signal.throwIfAborted();
        data = { entries: [], agents: [], total: 0, partial: false, localWorkspace, failed: true };
      }
      if (views.get(stateKey(request, context)) === state)
        follow(state, data.subagent ?? data.details);
      return { title, children: [], data };
    },
  };
}
