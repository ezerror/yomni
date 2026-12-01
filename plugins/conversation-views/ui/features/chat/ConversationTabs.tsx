import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  ConversationExecutorRef,
  ConversationSearchResult,
  ModelProfile,
  ModelSelection,
  AgentLaunchSurface,
  SessionId,
} from "@yomni/contracts";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { Folder, MessageSquare, Plus } from "@yomni/ui/icons";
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
import { TabLauncher } from "./TabLauncher";
import "./conversation-tabs.css";

export interface ConversationTab {
  readonly id: string;
  readonly sessionId?: SessionId;
  readonly projectId: string;
  readonly title?: string;
}

export function ConversationTabs({
  activeId,
  tabs,
  disabled,
  projectIds,
  profiles,
  preferredModel,
  onNew,
  onModelSettings,
  onAgentSettings,
  onAgentLaunchError,
  localAgentLaunch,
  onHistory,
  onSelect,
  onClose,
  onReorder,
}: {
  activeId: string;
  tabs: readonly ConversationTab[];
  disabled: boolean;
  projectIds: readonly string[];
  profiles: readonly ModelProfile[];
  preferredModel: ModelSelection;
  onNew(
    executor?: ConversationExecutorRef,
    model?: ModelSelection,
    launchAgentId?: string,
  ): void;
  onModelSettings(): void;
  onAgentSettings(): void;
  onAgentLaunchError(): void;
  localAgentLaunch: boolean;
  onHistory(item: ConversationSearchResult): void;
  onSelect(tab: ConversationTab): void;
  onClose(tab: ConversationTab): void;
  onReorder(id: string, target: string, edge: "before" | "after"): void;
}) {
  const { t } = useTranslation("core");
  const panels = usePanels();
  const { descriptors, projectId, accountKey } = usePluginUi();
  const { connections } = useApplicationServices();
  const inFlight = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => inFlight.current?.abort(), [projectId, accountKey]);
  const terminal = descriptors.find((item) =>
    item.nativeCapabilities?.includes("terminal"),
  );
  const launchAgent = async (
    agentId: string,
    model?: ModelSelection,
    surface?: AgentLaunchSurface,
  ) => {
    inFlight.current?.abort();
    if (surface !== "terminal" && model?.harness) {
      panels.selectMainPanel("");
      onNew(undefined, model);
      return;
    }
    const pending = new AbortController();
    inFlight.current = pending;
    try {
      const result = await connections
        .withScope({
          projectId: domainProjectId(projectId),
          signal: pending.signal,
        })
        .resolveLaunch({
          agentId,
          surface: surface ?? (model ? "chat" : undefined),
          selection: surface === "terminal" ? model : undefined,
        });
      if (pending.signal.aborted) return;
      if (result.surface === "terminal") {
        if (!terminal) {
          onAgentLaunchError();
          return;
        }
        panels.openMain(
          terminal.id,
          result.name,
          JSON.stringify({ agentLaunchTicket: result.ticket }),
          undefined,
          { transient: true },
        );
      } else {
        const selection = model ?? result.selection;
        if (!selection) {
          onModelSettings();
          return;
        }
        panels.selectMainPanel("");
        onNew(undefined, selection, result.agentId);
      }
    } catch (error) {
      if (!pending.signal.aborted) {
        console.warn("Agent launch could not be resolved", error);
        onAgentLaunchError();
      }
    } finally {
      if (inFlight.current === pending) inFlight.current = undefined;
    }
  };
  const reorder = useTabReorder(
    "conversations",
    tabs.map(({ id }) => id),
    onReorder,
  );
  const detachDrop = usePanelDrop(dockPanelDrag, !disabled, panels.detachPanel);
  const selected = panels.activeMainPanel || activeId;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [addAnchor, setAddAnchor] = useState<HTMLElement | null>(null);
  const addId = useId();
  const listLabel = t("conversation.tabs.search");
  const closeLabel = t("conversation.tabs.close");
  const addLabel = t("conversation.tabs.add");
  const label = (tab: ConversationTab) => tab.title || t("conversation.new");
  const icon = (tab: ConversationTab) =>
    domainProjectId(tab.projectId) ? (
      <Folder size={14} />
    ) : (
      <MessageSquare size={14} />
    );
  const select = (tab: ConversationTab) => {
    if (disabled) return;
    setAnchor(null);
    panels.selectMainPanel("");
    onSelect(tab);
  };
  const close = (tab: ConversationTab) => {
    if (!disabled) onClose(tab);
  };
  const canClose = (tab: ConversationTab) => !!tab.sessionId || tabs.length > 1;
  const toolTabs = panels.mainPanels.map(({ id, tab }) => ({
    id,
    tab,
    label: tab.contentTitle || tab.title,
    icon: (
      <PanelTabIcon
        tab={tab}
        launcher={descriptors.find(({ id }) => id === tab.id)?.launcher}
      />
    ),
  }));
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

  return (
    <div className="conversation-tabs" {...detachDrop}>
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
              onClose={canClose(tab) ? () => close(tab) : undefined}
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
            draggable={!disabled}
            onDragStart={(event) => {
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
            onLaunchAgent={launchAgent}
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
              onNew(undefined, model);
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
            if (tab && canClose(tab)) close(tab);
            else if (!tab) panels.closeMainPanel(id);
          }}
        />
      </PopoverMorph>
    </div>
  );
}
