import { isAbsolute } from "node:path";
import { z } from "zod";
import type { PluginUiRenderer } from "@yomni/contracts";
import type {
  AgentSessionHistoryAction, AgentSessionHistoryDetails, AgentSessionHistoryPage,
  AgentSessionHistoryQuery,
} from "@yomni/contracts/model-cli";
import { AGENT_SESSION_HISTORY_PANEL } from "@yomni/contracts/model-cli";
import type { HistoryResume } from "./session-history-resume";
import type { HistoryRecord } from "./session-history";
import { SessionHistory, type HistoryChatSource, type HistoryContext, type HistoryWorkspace } from "./session-history-service";

const queryInput = z.object({
  scope: z.enum(["workspace", "project", "all"]).optional(),
  text: z.string().max(240).optional(),
  agents: z.array(z.string().max(40)).max(40).optional(),
  hideEmpty: z.boolean().optional(),
  sort: z.enum(["updated", "created", "relevance"]).optional(),
}).strict();
const rowActions = ["continue", "jump-workspace", "resume", "fork-terminal", "copy-command", "copy-id", "copy-path", "open-log", "reveal-log", "open-workspace", "resume-chat", "handoff", "delete"] as const;
const rowActionInput = z.object({ key: z.string().max(100), action: z.enum(rowActions), modelId: z.string().max(600).optional() }).strict();
const readActions = ["refresh", "query", "more", "details", "subagent-details", "close-details"];

export type HistoryPanelEffect = { token: number } & (
  { text: string } | { log: string; truncated: boolean } |
  { conversationId: string; projectId?: string }
);
export type HistoryPanelView = AgentSessionHistoryPage & {
  details?: AgentSessionHistoryDetails;
  subagent?: AgentSessionHistoryDetails;
  effect?: HistoryPanelEffect;
  failed?: boolean;
  loading?: boolean;
  localWorkspace: boolean;
};

type State = {
  query: AgentSessionHistoryQuery;
  pages: number;
  selected?: string;
  selectedSubagent?: string;
  effect?: HistoryPanelEffect;
  refresh?: boolean;
  terminalTicket?: string;
  pending?: Promise<void>;
  scanFailed?: boolean;
  scope?: { projectId?: string | undefined; workspacePath?: string | undefined; promise: Promise<HistoryContext> };
};

export function sessionHistoryPanel(history: SessionHistory, ports: {
  background?: { signal: AbortSignal; invalidate: () => void };
  workspaces: (context: HistoryContext) => Promise<readonly HistoryWorkspace[]>;
  ticket: (launch: HistoryResume, projectId: string | undefined, sessionId?: string) => string;
  prepareTerminalWorkspace?: (workspace: HistoryWorkspace, context: HistoryContext) => Promise<string>;
  jumpWorkspace?: (workspace: HistoryWorkspace, context: HistoryContext) => Promise<string>;
  queueTerminal?: (ticket: string, conversationId: string, projectId: string | undefined) => void;
  canNavigate?: boolean;
  reveal: (path: string, context: HistoryContext) => Promise<void>;
  openWorkspace: (path: string, context: HistoryContext) => Promise<void>;
  chatSources?: (signal: AbortSignal) => Promise<readonly HistoryChatSource[] | undefined>;
  canBindWorkspace?: boolean;
  findChat?: (record: HistoryRecord, projectId: string, signal: AbortSignal) => Promise<string | undefined>;
  openChat?: (record: HistoryRecord, resume: boolean, context: HistoryContext, modelId?: string) => Promise<string>;
}): PluginUiRenderer {
  const views = new Map<string, State>();
  let token = 0;
  const resolveScope = async (context: HistoryContext): Promise<HistoryContext> => {
    const [workspaces, chatSources] = await Promise.all([ports.workspaces(context), ports.chatSources?.(context.signal)]);
    return { ...context, workspaces, canBindWorkspace: ports.canBindWorkspace === true, canNavigate: ports.canNavigate === true, ...(chatSources ? { chatSources } : {}) };
  };
  const stateKey = (request: Parameters<PluginUiRenderer["render"]>[0], context: HistoryContext) =>
    request.mountId ?? JSON.stringify([context.projectId, context.workspacePath, request.sessionId, request.resource]);
  const stateFor = (key: string) => {
    const saved = views.get(key);
    if (saved) return saved;
    const state: State = { query: { scope: "workspace" }, pages: 1 };
    if (views.size >= 64) views.delete(views.keys().next().value!);
    views.set(key, state);
    return state;
  };
  return {
    id: AGENT_SESSION_HISTORY_PANEL,
    scope: "project",
    restoreVersion: 1,
    frontend: "history",
    launcher: {
      title: "Agent Session History", icon: "box", defaultRegion: "right", defaultOrder: 100,
      locales: { zh: { title: "代理会话历史" } },
    },
    requiredPermissions: ["yomni.model-cli.session-history.read"],
    actions: [...readActions, "session-action", "launch-terminal"],
    readOnlyActions: readActions,
    actionLimits: { timeoutMs: 120_000, maxValueChars: 4096 },
    async act(action, context, request) {
      const state = stateFor(stateKey(request, context));
      delete state.effect;
      delete state.terminalTicket;
      if (action.id === "launch-terminal") {
        state.terminalTicket = z.string().uuid().parse(action.value);
        return;
      }
      if (action.id === "more") { state.pages++; return; }
      if (action.id === "refresh") {
        state.refresh = true;
        delete state.scanFailed;
        delete state.scope;
        return;
      }
      if (action.id === "details") {
        const key = z.string().max(100).parse(action.value);
        history.details(key, context);
        state.selected = key;
        delete state.selectedSubagent;
        return;
      }
      if (action.id === "subagent-details" && state.selected) {
        const key = z.string().max(100).parse(action.value);
        if (!history.details(state.selected).subagents.some((item) => item.key === key))
          throw new Error("Subagent session is unavailable");
        if (key === state.selectedSubagent) delete state.selectedSubagent;
        else state.selectedSubagent = key;
        return;
      }
      if (action.id === "close-details") { delete state.selected; delete state.selectedSubagent; return; }
      if (action.id === "query") {
        const parsed = queryInput.parse(JSON.parse(action.value ?? "{}"));
        state.query = {
          scope: parsed.scope ?? "workspace", hideEmpty: parsed.hideEmpty ?? false,
          ...(parsed.agents ? { agents: parsed.agents } : {}),
          ...(parsed.text ? { text: parsed.text } : {}),
          ...(parsed.sort ? { sort: parsed.sort } : {}),
        };
        state.pages = 1;
        delete state.scanFailed;
        delete state.selected;
        delete state.selectedSubagent;
        return;
      }
      const input = rowActionInput.parse(JSON.parse(action.value ?? "{}"));
      const resolved = await resolveScope(context);
      const result = await history.perform(input.key, input.action satisfies AgentSessionHistoryAction, resolved);
      const targetProject = result.launchWorkspace?.projectId ?? result.conversationWorkspace?.projectId ?? context.projectId;
      const openConversation = (conversationId: string, projectId = targetProject) => {
        state.effect = {
          token: ++token, conversationId,
          ...(projectId && projectId !== context.projectId ? { projectId } : {}),
        };
      };
      if (result.existingChat) {
        const { record, projectId } = result.existingChat;
        const id = await ports.findChat?.(record, projectId, context.signal);
        if (id) { openConversation(id, projectId); return; }
      }
      if (result.jumpWorkspace) {
        const id = await ports.jumpWorkspace?.(result.jumpWorkspace, resolved);
        if (!id) throw new Error("The original workspace could not be opened.");
        openConversation(id, result.jumpWorkspace.projectId);
        return;
      }
      if (result.launch) {
        const conversationId = result.launchWorkspace &&
          await ports.prepareTerminalWorkspace?.(result.launchWorkspace, resolved);
        if (result.launchWorkspace && (!conversationId || !ports.queueTerminal))
          throw new Error("Open the original workspace before resuming.");
        const ticket = ports.ticket(result.launch, targetProject, conversationId);
        if (conversationId) {
          ports.queueTerminal!(ticket, conversationId, targetProject);
          openConversation(conversationId);
        } else {
          state.terminalTicket = ticket;
        }
      }
      if (result.text) state.effect = { token: ++token, text: result.text };
      if (result.log !== undefined) state.effect = { token: ++token, log: result.log, truncated: result.truncated ?? false };
      if (result.reveal) await ports.reveal(result.reveal, context);
      if (result.workspace) await ports.openWorkspace(result.workspace, context);
      if (result.conversation && ports.openChat)
        openConversation(await ports.openChat(result.conversation, input.action !== "handoff", {
          ...resolved, projectId: targetProject,
        }, input.action === "handoff" ? input.modelId : undefined));
      if (input.action === "delete") delete state.selected;
    },
    unmount(request, context) { views.delete(stateKey(request, context)); },
    async render(request, context, execution) {
      const state = stateFor(stateKey(request, context));
      if ((request.action?.id === "session-action" || request.action?.id === "launch-terminal") && state.terminalTicket) {
        const ticket = state.terminalTicket;
        delete state.terminalTicket;
        if (!execution) throw new Error("Terminal command dispatch is unavailable");
        await execution.command.execute("yomni.terminal.open", { agentLaunchTicket: ticket });
      }
      const title = request.locale.startsWith("zh") ? "代理会话历史" : "Agent Session History";
      const localWorkspace = isAbsolute(context.workspacePath ?? "");
      let data: HistoryPanelView;
      try {
        const background = ports.background;
        const refresh = state.refresh === true;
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
            const promise = resolveScope({ ...context, signal: background.signal });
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
          [scoped] = await Promise.all([resolveScope(context), pending]);
        }
        context.signal.throwIfAborted();
        const page = history.page(state.query, scoped, state.pages * 50);
        data = { ...page, localWorkspace,
          ...(background && pending && state.pending === pending ? { loading: true } : {}),
          ...(state.scanFailed ? { failed: true } : {}),
        };
        if (state.selected) {
          try {
            data.details = history.details(state.selected, scoped);
            if (state.selectedSubagent && data.details.subagents.some((entry) => entry.key === state.selectedSubagent))
              data.subagent = history.details(state.selectedSubagent, scoped);
          }
          catch { delete state.selected; }
        }
        if (state.effect) data.effect = state.effect;
      } catch {
        context.signal.throwIfAborted();
        data = { entries: [], agents: [], total: 0, partial: false, localWorkspace, failed: true };
      }
      return { title, children: [], data };
    },
  };
}
