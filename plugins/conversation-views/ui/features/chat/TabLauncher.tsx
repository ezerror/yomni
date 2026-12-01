import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  normalizeBrowserUrl,
  type AgentLaunchCatalog,
  type AgentLaunchCatalogItem,
  type AgentLaunchSurface,
  type ConversationSearchResult,
  type ModelProfile,
  type ModelSelection,
} from "@yomni/contracts";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import {
  CommandMenu,
  filterCommandMenuItems,
  type CommandMenuItem,
} from "@yomni/ui/command-menu";
import {
  Folder,
  Globe,
  MessageSquare,
  MessageSquarePlus,
  Settings2,
  Terminal,
} from "@yomni/ui/icons";
import { PanelDockAction } from "@yomni/ui/panel-dock";
import { Tooltip } from "@yomni/ui/tooltip";
import { Button, isImeComposing } from "@yomni/ui/primitives";
import { UiProvider } from "@yomni/ui/provider";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { YomniLogo } from "@yomni/ui/yomni-logo";
import { usePanels, usePluginUi, useUiSlotDirectory } from "@yomni/ui-runtime";
import { conversationApi } from "../../app/conversation-api";
import { useQuickOpenFileSearch } from "../../app/QuickOpenFiles";
import { ModelMenu } from "./ModelMenu";
import {
  piChatHarness,
  tabChatOptions,
  tabLaunchRuntimes,
  tabStandaloneChatOptions,
  tabTerminalSelection,
  yomniChatHarness,
} from "./tab-launch-runtimes";

type LauncherAction = CommandMenuItem & { run(): void | Promise<void> };
type LauncherAgent = ReturnType<typeof tabChatOptions> & {
  id: string;
  name: string;
  catalog?: AgentLaunchCatalogItem;
  canChat: boolean;
  canTerminal: boolean;
  surface: AgentLaunchSurface;
};
const configurationWidth = 376;

function webAddress(input: string): string | undefined {
  if (!/^(https?:\/\/|\/\/)/i.test(input) || input.length > 4000) return;
  try {
    return normalizeBrowserUrl(input);
  } catch {
    return;
  }
}

function LauncherPanel({
  id,
  name,
  children,
}: {
  id: string;
  name: string;
  children: ReactNode;
}) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (host && !host.contains(document.activeElement))
      host.querySelector<HTMLElement>("[data-launch-choice]")?.focus();
  }, [host]);
  return (
    <section
      ref={setHost}
      id={id}
      aria-label={name}
      className="tab-launcher-configuration"
    >
      <UiProvider inheritTheme portalContainer={host ?? undefined}>
        {children}
      </UiProvider>
    </section>
  );
}

function AgentChatOptions({
  name,
  profiles,
  initialModel,
  agent,
  onChat,
  onTerminal,
  onSettings,
}: {
  name: string;
  profiles: readonly ModelProfile[];
  initialModel: ModelSelection;
  agent?: AgentLaunchCatalogItem | undefined;
  onChat(model: ModelSelection): void;
  onTerminal?: ((model?: ModelSelection) => void) | undefined;
  onSettings(): void;
}) {
  const { t } = useTranslation("core");
  const { projectId } = usePluginUi();
  const [model, setModel] = useState(initialModel);
  const [pending, setPending] = useState(false);
  const selected = profiles.find(
    (profile) =>
      profile.id === model.profileId && profile.models.includes(model.model),
  );
  const terminalSelection = tabTerminalSelection(agent, profiles, model);
  const terminalDefaults = agent?.terminalDefaultReady ?? true;
  const canStartTerminal = !!terminalSelection || terminalDefaults;
  return (
    <>
      <ModelMenu
        inline
        inlineName={name}
        projectId={projectId}
        profiles={profiles}
        selection={model}
        disabled={false}
        onPendingChange={setPending}
        onChange={setModel}
        onSettings={onSettings}
      />
      <footer className="tab-launcher-start">
        {onTerminal && (
          <Tooltip
            content={t(
              terminalSelection
                ? "conversation.tabs.terminalSelectedModel"
                : terminalDefaults
                  ? "conversation.tabs.terminalDefaults"
                  : "conversation.tabs.terminalModelUnavailable",
            )}
          >
            <Button
              size="small"
              disabled={pending || !canStartTerminal}
              onClick={() => onTerminal(terminalSelection)}
            >
              <Terminal size={15} />
              {t(
                terminalSelection || !terminalDefaults
                  ? "conversation.tabs.openTerminal"
                  : "conversation.tabs.openTerminalWithDefaults",
              )}
            </Button>
          </Tooltip>
        )}
        <Button
          size="small"
          variant="primary"
          disabled={pending || !selected}
          onClick={() => onChat(model)}
        >
          <MessageSquare size={15} />
          {t("conversation.tabs.openChat")}
        </Button>
      </footer>
    </>
  );
}

export function TabLauncher({
  id,
  tabs,
  projectIds,
  profiles,
  preferredModel,
  onTab,
  onHistory,
  onNew,
  onModelSettings,
  onAgentSettings,
  onLaunchAgent,
  localAgentLaunch,
  onClose,
  onEscape,
}: {
  id: string;
  tabs: readonly CommandMenuItem[];
  projectIds: readonly string[];
  profiles: readonly ModelProfile[];
  preferredModel: ModelSelection;
  onTab(id: string): void;
  onHistory(item: ConversationSearchResult): void;
  onNew(model?: ModelSelection): void;
  onModelSettings(): void;
  onAgentSettings(): void;
  onLaunchAgent(
    id: string,
    model?: ModelSelection,
    surface?: AgentLaunchSurface,
  ): Promise<void>;
  localAgentLaunch: boolean;
  onClose(): void;
  onEscape(): void;
}) {
  const { t, i18n } = useTranslation("core");
  const panels = usePanels();
  const { connections } = useApplicationServices();
  const descriptors = useUiSlotDirectory("yomni.app-conversations.panels");
  const { projectId, sessionId } = usePluginUi();
  const [query, setQuery] = useState("");
  const [configuration, setConfiguration] = useState<string>();
  const [agentCatalog, setAgentCatalog] = useState<AgentLaunchCatalog | null>();
  useEffect(() => {
    if (!localAgentLaunch) return;
    const controller = new AbortController();
    void connections
      .withScope({ signal: controller.signal })
      .launchCatalog({})
      .then((value) => {
        if (!controller.signal.aborted) setAgentCatalog(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setAgentCatalog(null);
      });
    return () => controller.abort();
  }, [connections, localAgentLaunch]);
  const root = useRef<HTMLDivElement>(null);
  const configurationOrigin = useRef<HTMLElement | null>(null);
  const [configurationSide, setConfigurationSide] = useState<
    "left" | "right" | "bottom"
  >("bottom");
  const configurationId = `${id}-runtime`;
  const runtimes = useMemo(() => tabLaunchRuntimes(profiles), [profiles]);
  const dismissConfiguration = () => {
    setConfiguration(undefined);
    configurationOrigin.current?.focus();
  };
  useLayoutEffect(() => {
    const launcher = root.current;
    if (!configuration || !launcher) return;
    const panel = document.getElementById(configurationId);
    const position = () => {
      const { left, right, top } = launcher.getBoundingClientRect();
      const space = configurationWidth + 30;
      setConfigurationSide(
        window.innerWidth - right >= space
          ? "right"
          : left >= space
            ? "left"
            : "bottom",
      );
      const trigger = launcher.querySelector(
        '.yomni-command-menu-secondary[aria-expanded="true"]',
      );
      if (panel && trigger) {
        const rowTop = trigger.getBoundingClientRect().top - top;
        const available = window.innerHeight - top - panel.offsetHeight - 8;
        panel.style.setProperty(
          "--tab-launch-configuration-top",
          `${Math.max(0, Math.min(rowTop, available))}px`,
        );
      }
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(launcher);
    if (panel) observer.observe(panel);
    let frame = 0;
    const schedulePosition = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(position);
    };
    window.addEventListener("resize", schedulePosition);
    launcher.addEventListener("scroll", schedulePosition, true);
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedulePosition);
      launcher.removeEventListener("scroll", schedulePosition, true);
    };
  }, [configurationId, configuration]);
  const term = query.trim();
  const url = webAddress(term);
  const launchers = descriptors.filter(
    (item) => item.launcher && !item.stageId,
  );
  const browser =
    launchers.find((item) => item.accepts === "web") ??
    launchers.find(
      (item) =>
        item.launcher?.icon === "globe" &&
        item.nativeCapabilities?.includes("web-preview"),
    );
  const files = launchers.find((item) => item.accepts === "file");
  const terminal = launchers.find((item) =>
    item.nativeCapabilities?.includes("terminal"),
  );
  const fileSearch = useQuickOpenFileSearch({
    projectId,
    sessionId,
    query: url ? "" : query,
    enabled: !!term && !url,
  });
  const [history, setHistory] = useState<{
    key: string;
    items: readonly ConversationSearchResult[];
  }>();
  const scopeKey = JSON.stringify(projectIds);
  const historyKey = JSON.stringify([scopeKey, term]);
  useEffect(() => {
    if (!term || url || term.length > 200) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void conversationApi
        .search(JSON.parse(scopeKey) as string[], term, controller.signal)
        .then((items) => {
          if (!controller.signal.aborted)
            setHistory({ key: historyKey, items });
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setHistory({ key: historyKey, items: [] });
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [term, url, scopeKey, historyKey]);

  const openConfiguration = (id: string) => {
    if (configuration === id) {
      dismissConfiguration();
      return;
    }
    configurationOrigin.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setConfiguration(id);
  };
  const secondaryAction = (id: string, label: string) => ({
    label,
    expanded: configuration === id,
    ...(configuration === id ? { controls: configurationId } : {}),
    run: () => openConfiguration(id),
  });
  const catalogAgents = localAgentLaunch ? (agentCatalog?.agents ?? []) : [];
  const managedAgents = catalogAgents.flatMap<LauncherAgent>((agent) => {
    const chatOptions = tabChatOptions(agent, runtimes, preferredModel);
    const canChat = agent.surfaces.includes("chat") || !!chatOptions.initialModel;
    const canTerminal = !!terminal && agent.terminalReady;
    if (!agent.enabled || (!canTerminal && !(canChat && (agent.installed || chatOptions.initialModel))))
      return [];
    // An in-process harness can add Chat to a preset that only described a terminal.
    const preferred = canChat && !agent.surfaces.includes("chat")
      ? (agentCatalog?.preferences.overrides[agent.id]?.surface ?? agentCatalog?.preferences.defaultSurface)
      : agent.surface;
    return [{
      id: agent.id,
      catalog: agent,
      name: agent.custom ? agent.name : agent.name.replace(/\s+CLI$/i, ""),
      canChat,
      canTerminal,
      surface: canChat && (preferred !== "terminal" || !canTerminal) ? "chat" : "terminal",
      ...chatOptions,
    }];
  });
  const piOptions = tabStandaloneChatOptions(piChatHarness, runtimes, preferredModel);
  const launchAgents: LauncherAgent[] = [
    {
      id: "yomni",
      name: "Yomni",
      canChat: true,
      canTerminal: false,
      surface: "chat",
      ...tabStandaloneChatOptions(yomniChatHarness, runtimes, preferredModel),
    },
    ...managedAgents,
    ...(localAgentLaunch && agentCatalog !== undefined && piOptions.initialModel && !catalogAgents.some(({ id }) => id === "pi")
      ? [{ id: "pi", name: "Pi", canChat: true, canTerminal: false, surface: "chat" as const, ...piOptions }]
      : []),
  ];
  const launch = async (entry: LauncherAgent, surface: AgentLaunchSurface, model?: ModelSelection) => {
    if (surface === "chat" && (!entry.catalog || model?.harness)) {
      onNew(model);
      return;
    }
    await onLaunchAgent(entry.id, model, surface);
  };
  const agentRows: LauncherAction[] = launchAgents.map(
    (entry) => {
      const { catalog: agent, name, canChat, canTerminal, initialModel, surface } = entry;
      const id = `launch-agent:${entry.id}`;
      const terminalSelection = tabTerminalSelection(agent, entry.chatProfiles, initialModel);
      const needsConnection =
        agent &&
        (surface === "chat"
          ? !initialModel && !agent.chatReady
          : !terminalSelection && agent.terminalDefaultReady === false);
      const chatSurface = surface === "chat";
      const description = needsConnection
        ? (chatSurface ? "connectForChat" : "connectForTerminal")
        : (chatSurface ? "chatSurface" : "terminalSurface");
      return {
        id,
        label: name,
        ...(agent ? { keywords: [agent.name] } : {}),
        description: t(`conversation.tabs.${description}`),
        icon:
          entry.id === "yomni" ? (
            <YomniLogo width={16} height={16} />
          ) : agent?.custom && !agent.adapterId ? (
            <Terminal size={15} />
          ) : (
            <ModelBrandIcon
              model={entry.id === "codex" ? "OpenAI" : name}
              size={16}
            />
          ),
        run: needsConnection
          ? onModelSettings
          : () => launch(entry, surface, surface === "chat" ? initialModel : terminalSelection),
        ...(canChat && (initialModel || agent?.chatReady || canTerminal)
          ? {
              secondaryAction: secondaryAction(
                id,
                t("conversation.tabs.launchOptions", { name }),
              ),
            }
          : {}),
      };
    },
  );
  const configuredAgent = launchAgents.find(
    ({ id }) => configuration === `launch-agent:${id}`,
  );
  const rows: LauncherAction[] = [];
  if (url && browser?.launcher) {
    const title = localizeMetadata(browser.launcher, i18n.language).title;
    rows.push({
      id: "open-url",
      label: t("conversation.tabs.openUrl"),
      description: url,
      icon: <Globe size={15} />,
      run: () => panels.openMain(browser.id, title, url),
    });
  }
  if (term) {
    const tabMatches = new Set(
      filterCommandMenuItems(tabs, term).map(({ id }) => id),
    );
    rows.push(
      ...tabs
        .filter(({ id }) => tabMatches.has(id))
        .map((tab) => ({
          ...tab,
          id: `tab:${tab.id}`,
          group: t("conversation.tabs.openTabs"),
          run: () => onTab(tab.id),
        })),
    );
    if (history?.key === historyKey)
      rows.push(
        ...history.items
          .filter(({ id }) => !tabMatches.has(id))
          .map((item) => ({
            id: `history:${item.id}`,
            label: item.title || t("conversation.new"),
            group: t("conversation.tabs.history"),
            icon: <MessageSquare size={15} />,
            run: () => onHistory(item),
          })),
      );
    const filePanel = fileSearch.panelId;
    if (filePanel && !url)
      rows.push(
        ...fileSearch.items.map((item) => ({
          ...item,
          id: `file:${item.id}`,
          group: t("conversation.tabs.projectFiles"),
          run: () => {
            const match = fileSearch.matches.get(item.id);
            if (match)
              panels.openMain(
                filePanel,
                item.label,
                JSON.stringify({
                  ...fileSearch.location,
                  path: match.path,
                  navigationId: crypto.randomUUID(),
                }),
                fileSearch.root,
              );
          },
        })),
      );
    const matchingIds = new Set(
      filterCommandMenuItems(agentRows, term).map(({ id }) => id),
    );
    rows.push(...agentRows.filter(({ id }) => matchingIds.has(id)));
  } else {
    rows.push(...agentRows);
  }

  const shortcuts = [
    {
      id: "new-conversation",
      label: t("conversation.new"),
      icon: <MessageSquarePlus size={16} />,
      run: onNew,
    },
    ...(
      [
        [terminal, Terminal],
        [browser, Globe],
        [files, Folder],
      ] as const
    ).flatMap(([item, Icon]) => {
      if (!item?.launcher) return [];
      const label = localizeMetadata(item.launcher, i18n.language).title;
      const multiple = item.launcher.multiple;
      return [
        {
          id: item.id,
          label,
          icon: <Icon size={16} />,
          run: () =>
            panels.openMain(
              item.id,
              label,
              multiple
                ? JSON.stringify({ instanceKey: crypto.randomUUID() })
                : undefined,
            ),
        },
      ];
    }),
  ];
  const emptyLabel = term
    ? t("conversation.tabs.noResults")
    : t(
        localAgentLaunch && agentCatalog === undefined
          ? "conversation.tabs.loadingCliLaunchers"
          : "conversation.tabs.noCliLaunchers",
      );
  const launchConfiguredAgent = (
    surface: AgentLaunchSurface,
    model?: ModelSelection,
  ) => {
    if (configuredAgent)
      void launch(configuredAgent, surface, model).finally(
        onClose,
      );
  };
  const openConnectionSettings = () => {
    onClose();
    onModelSettings();
  };
  return (
    <div
      ref={root}
      id={id}
      className="tab-launcher"
      data-configuration-side={configuration ? configurationSide : undefined}
      role="dialog"
      aria-label={t("conversation.tabs.add")}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          if (isImeComposing(event.nativeEvent)) return;
          event.preventDefault();
          if (configuration) dismissConfiguration();
          else onEscape();
        }
      }}
    >
      <CommandMenu
        className="tab-launcher-menu"
        items={rows}
        filterItems={false}
        showFooter={false}
        placeholder={t("conversation.tabs.launcherSearch")}
        emptyLabel={emptyLabel}
        onQueryChange={(value) => {
          setQuery(value);
          setConfiguration(undefined);
        }}
        onClose={onClose}
        onSelect={({ id }) => rows.find((item) => item.id === id)?.run()}
        afterSearch={
          <div
            className="tab-launcher-actions"
            role="group"
            aria-label={t("conversation.tabs.quickActions")}
          >
            {shortcuts.map(({ id, label, icon, run }) => (
              <Tooltip key={id} content={label}>
                <PanelDockAction
                  aria-label={label}
                  onClick={() => void Promise.resolve(run()).finally(onClose)}
                >
                  {icon}
                </PanelDockAction>
              </Tooltip>
            ))}
          </div>
        }
      />
      {!term && agentCatalog && localAgentLaunch && (
        <div className="tab-launcher-settings">
          <Button
            size="small"
            variant="quiet"
            onClick={() => {
              onClose();
              onAgentSettings();
            }}
          >
            <Settings2 size={15} />
            {t("conversation.tabs.agentLaunchSettings")}
          </Button>
        </div>
      )}
      {configuredAgent && (
        <LauncherPanel
          key={configuredAgent.id}
          id={configurationId}
          name={configuredAgent.name}
        >
          {configuredAgent.initialModel ? (
            <AgentChatOptions
              name={configuredAgent.name}
              profiles={configuredAgent.chatProfiles}
              initialModel={configuredAgent.initialModel}
              agent={configuredAgent.catalog}
              onChat={(model) => launchConfiguredAgent("chat", model)}
              onTerminal={
                configuredAgent.canTerminal
                  ? (model) => launchConfiguredAgent("terminal", model)
                  : undefined
              }
              onSettings={openConnectionSettings}
            />
          ) : (
            <div className="tab-launcher-choices">
              {configuredAgent.canChat && (
                <Button
                  variant="quiet"
                  size="small"
                  data-launch-choice
                  onClick={
                    configuredAgent.catalog?.chatReady
                      ? () => launchConfiguredAgent("chat")
                      : openConnectionSettings
                  }
                >
                  <MessageSquare size={15} />
                  {configuredAgent.catalog?.chatReady
                    ? t("conversation.tabs.openChat")
                    : t("conversation.tabs.connectAgent", {
                        name: configuredAgent.name,
                      })}
                </Button>
              )}
              {configuredAgent.canTerminal && (
                <Button
                  variant="quiet"
                  size="small"
                  data-launch-choice
                  onClick={
                    configuredAgent.catalog?.terminalDefaultReady === false
                      ? openConnectionSettings
                      : () => launchConfiguredAgent("terminal")
                  }
                >
                  <Terminal size={15} />
                  {t(
                    configuredAgent.catalog?.terminalDefaultReady === false
                      ? "conversation.tabs.connectForTerminal"
                      : "conversation.tabs.openTerminal",
                  )}
                </Button>
              )}
            </div>
          )}
        </LauncherPanel>
      )}
    </div>
  );
}
