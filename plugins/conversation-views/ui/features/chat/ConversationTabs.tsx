import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ConversationTabStore } from "./conversation-tab-store";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type {
  ConversationSearchResult,
  ManagedTerminalFinishResult,
  ModelProfile,
  ModelSelection,
  AgentLaunchSurface,
  AgentLaunchCatalogItem,
  SessionId,
} from "@yomni/contracts";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { createFrontendServiceHandle } from "@yomni/plugin-sdk/frontend-services";
import type { AgentSessionHistoryPresentation } from "@yomni/contracts/model-cli";
import { Folder, MessageSquare, Plus, Terminal } from "@yomni/ui/icons";
import {
  PanelDockAction,
  PanelDockTab,
  PanelTabList,
  PanelTabStrip,
} from "@yomni/ui/panel-dock";
import { PopoverMorph } from "@yomni/ui/popover-morph";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  dockPanelDrag,
  mainPanelDrag,
  PanelTabIcon,
  usePanelDrop,
  usePanels,
  usePluginUi,
  useTabReorder,
} from "@yomni/ui-runtime";
import { domainProjectId } from "../../app/project-scope";
import { useConversationPaneActive } from "./ConversationPanes";
import { TabLauncher } from "./TabLauncher";
import { conversationTerminalHandoff, tabTerminalSelection } from "./tab-launch-runtimes";
import { handoffFailure, type HandoffStage } from "./terminal-handoff-failure";
import { useStableEvent } from "./useStableEvent";
import "./conversation-tabs.css";

export interface ConversationTab {
  readonly id: string;
  readonly sessionId?: SessionId;
  readonly projectId: string;
  readonly title?: string;
}

function terminalResource(resource?: string): { handoffSession?: SessionId; historyTerminal?: boolean; historyKey?: string } {
  try {
    return JSON.parse(resource ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export function ConversationTabs({
  surfaceCommands,
  activeId,
  tabStore,
  titles,
  preview,
  disabled,
  closeDisabled,
  projectIds,
  profiles,
  preferredModel,
  savedModel,
  canHandoff,
  surfaceActionTarget,
  onAgentReturned,
  onPrepareAgentConversation,
  historyNavigationKey,
  onNew,
  onInstallAgent,
  agentTerminalDraft,
  onAgentTerminalDraftConsumed,
  onReplaceSetupTab,
  onNewAgentTerminal,
  onModelSettings,
  onAgentSettings,
  onAgentLaunchError,
  localAgentLaunch,
  onHistory,
  onSelect,
  onClose,
  onReorder,
}: {
  surfaceCommands: { execute(id: string, input: unknown): Promise<unknown> };
  activeId: string;
  tabStore: ConversationTabStore;
  titles: ReadonlyMap<SessionId, string | undefined>;
  preview?: ConversationTab | undefined;
  disabled: boolean;
  closeDisabled: boolean;
  projectIds: readonly string[];
  profiles: readonly ModelProfile[];
  preferredModel: ModelSelection;
  savedModel?: ModelSelection | undefined;
  canHandoff: boolean;
  surfaceActionTarget: HTMLElement | null;
  onAgentReturned(): Promise<void>;
  onPrepareAgentConversation(sessionId: SessionId): Promise<void>;
  historyNavigationKey?: number | undefined;
  onNew(
    model?: ModelSelection,
    launchAgentId?: string,
  ): void;
  onInstallAgent(agent: AgentLaunchCatalogItem): void;
  agentTerminalDraft: { sessionId: SessionId; agentId: string; model?: ModelSelection } | undefined;
  onAgentTerminalDraftConsumed(sessionId: SessionId): void;
  onReplaceSetupTab(sessionId: SessionId): void;
  onNewAgentTerminal(agentId: string, model: ModelSelection): void;
  onModelSettings(): void;
  onAgentSettings(): void;
  onAgentLaunchError(): void;
  localAgentLaunch: boolean;
  onHistory(item: ConversationSearchResult): void;
  onSelect(tab: ConversationTab): void;
  onClose(tab: ConversationTab): void;
  onReorder(id: string, target: string, edge: "before" | "after"): void;
}) {
  const { t, i18n } = useTranslation("core");
  const openTabs = useSyncExternalStore(tabStore.subscribe, tabStore.getSnapshot);
  const tabs = useMemo(() => {
    const current = openTabs.map((tab) =>
      tab.sessionId && tab.id !== activeId && titles.has(tab.sessionId)
        ? { ...tab, title: titles.get(tab.sessionId) }
        : tab,
    );
    if (preview && !current.some((tab) => tab.id === preview.id)) current.push(preview);
    return current;
  }, [openTabs, activeId, titles, preview]);
  const paneActive = useConversationPaneActive();
  const platform = useApplicationPlatform();
  const panels = usePanels();
  const { descriptors, projectId, accountKey } = usePluginUi({ select: "binding" });
  const { connections, diagnostics } = useApplicationServices();
  const inFlight = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => inFlight.current?.abort(), [projectId, accountKey]);
  const terminal = descriptors.find((item) =>
    item.nativeCapabilities?.includes("terminal"),
  );
  const [handoffAgents, setHandoffAgents] = useState<AgentLaunchCatalogItem[]>([]);
  const [changingSurface, setChangingSurface] = useState(false);
  const activeSession = tabs.find(({ id }) => id === activeId)?.sessionId;
  const showSwitchFailure = useStableEvent((
    error: unknown, stage: HandoffStage = "return", sessionId = activeSession,
  ) => {
    const { event, key } = handoffFailure(stage, error);
    void diagnostics?.record(event, sessionId);
    return surfaceCommands.execute("yomni.toast.show", {
      level: "error",
      text: t(key),
    }).catch((cause) => void diagnostics?.failure("terminal.handoff.notice", cause, 1, sessionId));
  });
  const panelFailure = (sessionId: SessionId) => (cause: unknown) =>
    void showSwitchFailure(cause, "panel", sessionId);
  const checkHandoff = Boolean(canHandoff && activeSession && localAgentLaunch);
  useEffect(() => {
    if (!checkHandoff) return;
    const controller = new AbortController();
    void connections.withScope({ signal: controller.signal }).launchCatalog()
      .then(({ agents }) => {
        if (!controller.signal.aborted) setHandoffAgents(agents.filter(
          (agent) => agent.enabled && agent.terminalHandoff,
        ));
      }).catch((cause) => {
        if (controller.signal.aborted) return;
        setHandoffAgents([]);
        // Background discovery must not interrupt opening an unrelated chat.
        void diagnostics?.record(handoffFailure("catalog", cause).event, activeSession);
      });
    return () => controller.abort();
  }, [connections, diagnostics, checkHandoff, activeSession, savedModel?.profileId, preferredModel.profileId]);
  const handoff = checkHandoff
    ? conversationTerminalHandoff(handoffAgents, profiles, savedModel, preferredModel)
    : undefined;
  const linkedTerminal = (sessionId?: SessionId) => panels.mainPanels.find(({ tab }) =>
    tab.id === terminal?.id && !!sessionId && terminalResource(tab.resource).handoffSession === sessionId);
  const terminalHandoff = linkedTerminal(activeSession);
  const linkedTerminalId = terminalHandoff?.id;
  const returning = !!terminalHandoff && panels.activeMainPanel === terminalHandoff.id;
  const restoreLinkedTerminal = useStableEvent((id: string) => panels.selectMainPanel(id));
  useEffect(() => {
    if (paneActive && linkedTerminalId) restoreLinkedTerminal(linkedTerminalId);
  }, [paneActive, linkedTerminalId, restoreLinkedTerminal]);
  const finishingPanels = useRef(new Set<string>());
  const finishTerminal = useStableEvent(async (entry: NonNullable<typeof terminalHandoff>, sessionId: SessionId, closing = false) => {
    if (!entry.tab.resource || finishingPanels.current.has(entry.id)) return false;
    finishingPanels.current.add(entry.id);
    const ownerProject = entry.tab.projectId ?? projectId;
    const finish = async (interrupt: boolean) => (await platform.services.call(
      "managedTerminalControl", "finish", { panel: entry.tab.resource, interrupt },
      { scope: { projectId: domainProjectId(ownerProject), sessionId } },
    )) as ManagedTerminalFinishResult;
    try {
      let result = await finish(false);
      // Busy is a normal control response, so the exception path never sees it.
      if (!result.ok && result.reason === "busy") {
        void diagnostics?.record({
          operation: closing ? "terminal.handoff.close" : "terminal.handoff.return",
          level: "warn",
          code: "TERMINAL_BUSY",
        }, sessionId);
      }
      if (!result.ok && closing) {
        const confirmed = await surfaceCommands.execute("yomni.dialog.confirm", {
          title: t("conversation.tabs.stopTerminalAgentTitle"),
          description: t("conversation.tabs.stopTerminalAgentDescription"),
          confirmText: t("conversation.tabs.stopTerminalAgentConfirm"),
        });
        if (confirmed !== true) return false;
        result = await finish(true);
      }
      if (!result.ok) {
        await surfaceCommands.execute("yomni.toast.show", {
          level: "warning",
          text: t("conversation.tabs.agentTerminalBusy"),
        });
        return false;
      }
      panels.closeMainPanel(entry.id);
      void onAgentReturned().catch((cause) => showSwitchFailure(cause, "return", sessionId));
      return true;
    } finally {
      finishingPanels.current.delete(entry.id);
    }
  });
  const showHistoryPresentation = useStableEvent(async (sessionId: SessionId, request: AgentSessionHistoryPresentation) => {
    if (!paneActive || activeSession !== sessionId) return;
    if (request.mode === "chat") {
      if (!terminalHandoff?.tab.resource) return;
      panels.selectMainPanel(terminalHandoff.id);
      await finishTerminal(terminalHandoff, sessionId);
      return;
    }
    if (!terminal) throw new Error("Terminal is unavailable.");
    const existing = request.historyKey && (terminalHandoff ?? panels.mainPanels.find(({ tab }) =>
      tab.id === terminal.id && terminalResource(tab.resource).historyKey === request.historyKey));
    if (existing) {
      panels.selectMainPanel(existing.id);
      return;
    }
    panels.openMain(terminal.id, request.title, JSON.stringify({
      agentLaunchTicket: request.ticket,
      ...(request.linked ? { handoffSession: sessionId } : { historyTerminal: true }),
      ...(request.historyKey ? { historyKey: request.historyKey } : {}),
    }), undefined, {
      mainOnly: true,
      ...(request.linked ? { onOpenFailure: panelFailure(sessionId) } : {}),
    });
  });
  const requestedHistory = useRef<number | undefined>(undefined);
  useEffect(() => {
    const domain = domainProjectId(projectId);
    if (!paneActive || disabled || !domain || !activeSession || historyNavigationKey === undefined ||
        requestedHistory.current === historyNavigationKey) return;
    requestedHistory.current = historyNavigationKey;
    const history = createFrontendServiceHandle(platform.services, "agentSessionHistory");
    void history.call("takePresentation", {}, { projectId: domain, sessionId: activeSession })
      .catch((cause) => {
        // This optional probe runs on ordinary chat navigation too.
        void diagnostics?.record(handoffFailure("history", cause).event, activeSession);
        return null;
      })
      .then((request) => {
        if (request) return showHistoryPresentation(activeSession, request as AgentSessionHistoryPresentation);
      })
      .catch((cause) => showSwitchFailure(cause, "history", activeSession));
  }, [paneActive, disabled, platform, diagnostics, projectId, activeSession, historyNavigationKey, showHistoryPresentation, showSwitchFailure]);
  const launchAgent = useStableEvent(async (
    agentId: string,
    model?: ModelSelection,
    surface?: AgentLaunchSurface,
    sessionId?: SessionId,
    replaceSetup?: SessionId,
  ) => {
    inFlight.current?.abort();
    if (surface !== "terminal" && model?.harness) {
      panels.selectMainPanel("");
      onNew(model);
      return;
    }
    const pending = new AbortController();
    inFlight.current = pending;
    try {
      if (sessionId) await onPrepareAgentConversation(sessionId);
      if (pending.signal.aborted) return;
      const result = await connections
        .withScope({
          projectId: domainProjectId(projectId),
          ...(sessionId ? { sessionId } : {}),
          signal: pending.signal,
        })
        .resolveLaunch({
          agentId,
          surface: surface ?? (model ? "chat" : undefined),
          selection: surface === "terminal" ? model : undefined,
          ...(sessionId ? { continueConversation: true } : {}),
        });
      if (pending.signal.aborted) return;
      if (result.surface === "terminal") {
        if (!terminal) {
          if (sessionId) void showSwitchFailure({ code: "TERMINAL_UNAVAILABLE" }, "resolve", sessionId);
          else onAgentLaunchError();
          return;
        }
        panels.openMain(
          terminal.id,
          result.name,
          JSON.stringify({
            agentLaunchTicket: result.ticket,
            ...(sessionId ? { handoffSession: sessionId } : {}),
          }),
          undefined,
          {
            mainOnly: true,
            ...(sessionId ? { onOpenFailure: panelFailure(sessionId) } : {}),
          },
        );
        if (replaceSetup) onReplaceSetupTab(replaceSetup);
      } else {
        const selection = model ?? result.selection;
        if (!selection) {
          onModelSettings();
          return;
        }
        panels.selectMainPanel("");
        onNew(selection, result.agentId);
      }
    } catch (error) {
      if (!pending.signal.aborted) {
        if (sessionId) void showSwitchFailure(error, "resolve", sessionId);
        else onAgentLaunchError();
      }
    } finally {
      if (inFlight.current === pending) inFlight.current = undefined;
    }
  });
  const startingTerminal = useRef<SessionId | undefined>(undefined);
  useEffect(() => {
    if (!terminal || disabled || !activeSession || agentTerminalDraft?.sessionId !== activeSession ||
        startingTerminal.current === activeSession) return;
    startingTerminal.current = activeSession;
    onAgentTerminalDraftConsumed(activeSession);
    const model = agentTerminalDraft.model;
    void launchAgent(
      agentTerminalDraft.agentId,
      model,
      "terminal",
      model ? activeSession : undefined,
      model ? undefined : activeSession,
    );
  }, [activeSession, agentTerminalDraft, disabled, launchAgent, onAgentTerminalDraftConsumed, terminal]);
  const changeSurface = async () => {
    if (!activeSession || changingSurface) return false;
    setChangingSurface(true);
    try {
      if (terminalHandoff?.tab.resource) {
        if (panels.activeMainPanel !== terminalHandoff.id) {
          panels.selectMainPanel(terminalHandoff.id);
          return true;
        }
        return await finishTerminal(terminalHandoff, activeSession);
      } else if (handoff) {
        await launchAgent(handoff.agent.id, handoff.selection, "terminal", activeSession);
      }
      return true;
    } catch (error) {
      void showSwitchFailure(error);
      return false;
    } finally {
      setChangingSurface(false);
    }
  };
  const reorder = useTabReorder(
    "conversations",
    tabs.map(({ id }) => id),
    onReorder,
  );
  const detachDrop = usePanelDrop(dockPanelDrag, !disabled, panels.detachPanel);
  const selected = returning ? activeId : panels.activeMainPanel || activeId;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [addAnchor, setAddAnchor] = useState<HTMLElement | null>(null);
  const addId = useId();
  const listLabel = t("conversation.tabs.search");
  const closeLabel = t("conversation.tabs.close");
  const addLabel = t("conversation.tabs.add");
  const label = (tab: ConversationTab) => tab.title || t("conversation.new");
  const icon = (tab: ConversationTab) =>
    tab.sessionId && tab.sessionId === activeSession && returning ? <Terminal size={14} /> :
    domainProjectId(tab.projectId) ? (
      <Folder size={14} />
    ) : (
      <MessageSquare size={14} />
    );
  const select = (tab: ConversationTab) => {
    if (disabled) return;
    setAnchor(null);
    if (returning && tab.sessionId === activeSession) return;
    if (!returning) panels.selectMainPanel("");
    onSelect(tab);
  };
  const close = (tab: ConversationTab) => {
    if (closeDisabled) return;
    const entry = linkedTerminal(tab.sessionId);
    if (entry && tab.sessionId) {
      void finishTerminal(entry, tab.sessionId, true)
        .then((finished) => { if (finished) onClose(tab); })
        .catch((cause) => showSwitchFailure(cause, "return", tab.sessionId));
    } else onClose(tab);
  };
  const canClose = () => !closeDisabled;
  const toolTabs = panels.mainPanels.flatMap(({ id, tab }) => {
    const resource = tab.id === terminal?.id ? terminalResource(tab.resource) : {};
    if (resource.handoffSession) return [];
    return [{
      id,
      tab,
      label: resource.historyTerminal ? tab.title : tab.contentTitle || tab.title,
      icon: <PanelTabIcon tab={tab} launcher={descriptors.find(({ id }) => id === tab.id)?.launcher} />,
    }];
  });
  const items = [
    ...tabs.map((tab) => ({ id: tab.id, label: label(tab), icon: icon(tab) })),
    ...toolTabs,
  ];
  const selectTool = (id: string) => {
    if (disabled) return;
    setAnchor(null);
    panels.selectMainPanel(id);
  };
  const toolCloseLabel = t("conversation.tabs.closePanel");
  const handoffLabel = t(returning
    ? "conversation.tabs.returnAgentToChat"
    : "conversation.tabs.continueAgentInTerminal");
  const showSurfaceAction = terminal && (
    returning || (!panels.activeMainPanel && (handoff || terminalHandoff))
  );

  return (
    <div className="conversation-tabs" {...detachDrop}>
      {surfaceActionTarget && showSurfaceAction && createPortal(
        <Tooltip content={handoffLabel}>
          <PanelDockAction
            className="conversation-surface-action"
            aria-label={handoffLabel}
            aria-busy={changingSurface}
            disabled={disabled || changingSurface}
            onClick={() => void changeSurface()}
          >
            {returning ? <MessageSquare size={15} aria-hidden="true" /> : <Terminal size={15} aria-hidden="true" />}
          </PanelDockAction>
        </Tooltip>,
        surfaceActionTarget,
      )}
      <PanelTabStrip
        activeId={selected}
        listLabel={listLabel}
        onOpenList={(target) => {
          setAddAnchor(null);
          setAnchor(target);
        }}
        trailingAction={
          <Tooltip content={addLabel}>
            <PanelDockAction
              aria-label={addLabel}
              aria-haspopup="dialog"
              aria-expanded={!!addAnchor}
              aria-controls={addAnchor ? addId : undefined}
              disabled={disabled}
              onClick={(event) => {
                setAnchor(null);
                setAddAnchor(addAnchor ? null : event.currentTarget);
              }}
            >
              <Plus size={16} />
            </PanelDockAction>
          </Tooltip>
        }
      >
        {tabs.map((tab) => (
          <div
            key={tab.id}
            className="panel-tab"
            data-panel-tab-id={tab.id}
            draggable={!disabled}
            data-dragging={reorder.dragging === tab.id || undefined}
            data-drop-edge={
              reorder.target?.key === tab.id && reorder.dragging !== tab.id
                ? reorder.target.edge
                : undefined
            }
            onDragStart={(event) => reorder.start(event, tab.id)}
            onDragOver={(event) => reorder.over(event, tab.id)}
            onDrop={(event) => reorder.drop(event, tab.id)}
            onKeyDown={(event) => {
              if (!disabled) reorder.onKeyDown(event, tab.id);
            }}
            onDragEnd={reorder.end}
          >
            <PanelDockTab
              active={tab.id === selected}
              icon={icon(tab)}
              title={label(tab)}
              closeLabel={closeLabel}
              onSelect={() => select(tab)}
              onClose={() => close(tab)}
            >
              {label(tab)}
            </PanelDockTab>
          </div>
        ))}
        {toolTabs.map(({ id, tab, label, icon }) => (
          <div
            key={id}
            data-panel-tab-id={id}
            className="panel-tab"
            draggable={!disabled && !tab.mainOnly}
            onDragStart={(event) => {
              if (tab.mainOnly) return;
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData(mainPanelDrag, id);
            }}
          >
            <PanelDockTab
              id={`main-tool-tab-${id}`}
              active={id === selected}
              icon={icon}
              title={label}
              closeLabel={toolCloseLabel}
              onSelect={() => selectTool(id)}
              onClose={() => panels.closeMainPanel(id)}
            >
              {tab.dirty ? "• " : ""}
              {label}
            </PanelDockTab>
          </div>
        ))}
      </PanelTabStrip>
      <PopoverMorph
        open={!!addAnchor && !disabled}
        anchor={addAnchor}
        align="auto"
        horizontalBoundary={
          addAnchor?.closest<HTMLElement>(".workbench-chat") ?? undefined
        }
        onOpenChange={(open) => {
          if (!open) setAddAnchor(null);
        }}
        className="tab-launcher-popover"
      >
        {addAnchor && !disabled && (
          <TabLauncher
            id={addId}
            tabs={items}
            projectIds={projectIds}
            profiles={profiles}
            preferredModel={preferredModel}
            onModelSettings={onModelSettings}
            onAgentSettings={onAgentSettings}
            onInstallAgent={onInstallAgent}
            onLaunchAgent={async (agent, model, surface) => {
              if (surface === "terminal" && agent.terminalHandoff && model &&
                  (!agent.terminalModelAdapterId || !model.harness)) {
                onNewAgentTerminal(agent.id, model);
              } else {
                await launchAgent(agent.id, model, surface);
              }
            }}
            localAgentLaunch={localAgentLaunch}
            onTab={(id) => {
              const tab = tabs.find((item) => item.id === id);
              if (tab) select(tab);
              else selectTool(id);
            }}
            onHistory={(item) => {
              panels.selectMainPanel("");
              onHistory(item);
            }}
            onNew={(model) => {
              panels.selectMainPanel("");
              onNew(model);
            }}
            onClose={() => setAddAnchor(null)}
            onEscape={() => {
              addAnchor.focus();
              setAddAnchor(null);
            }}
          />
        )}
      </PopoverMorph>
      <PopoverMorph
        open={!!anchor}
        anchor={anchor}
        align="start"
        onOpenChange={(open) => {
          if (!open) setAnchor(null);
        }}
        className="conversation-tabs-list"
      >
        <PanelTabList
          items={items}
          activeId={selected}
          searchLabel={listLabel}
          emptyLabel={t("conversation.tabs.noMatches")}
          closeLabel={closeLabel}
          onSelect={(id) => {
            const tab = tabs.find((item) => item.id === id);
            if (tab) select(tab);
            else selectTool(id);
          }}
          onClose={(id) => {
            const tab = tabs.find((item) => item.id === id);
            if (tab && canClose()) close(tab);
            else if (!tab) panels.closeMainPanel(id);
          }}
        />
      </PopoverMorph>
    </div>
  );
}
