import { useWorkspaceAccount } from "../features/accounts/AccountGate";
import { useBrowserAnnotations } from "./use-browser-annotations";
import {
  useConversationReadTracking,
  useConversationUnread,
} from "../features/conversations/conversation-read-state";
import {
  ChatApp,
  Button,
  AssistantModeSwitch,
  AssistantList,
  type AssistantMode,
} from "@anypal/ui";
import {
  useAssistants,
  type AssistantsController,
} from "../features/assistants/useAssistants";
import { useAssistantControls } from "../features/assistants/AssistantControls";
import { useAssistantTasks } from "../features/assistants/useAssistantTasks";
import type { AssistantSummary } from "@anypal/contracts";
import { reportOperationError } from "../features/errors/operation-error-events";
import "../features/assistants/assistant-i18n";
import { ActivityBar } from "./ActivityBar";
import type { SidebarDropEdge } from "./sidebar-drag";
import { useWorkbenchPlacement } from "./workbench-placement";
import { WorkbenchEntry, WorkbenchDropZone } from "./WorkbenchNavigation";
import { AppUpdateEntry } from "../features/app-updates/AppUpdateEntry";
import { PublicTasks } from "../features/public-capabilities/PublicTasks";
import { AccountMenu } from "../features/accounts/AccountMenu";
import { PluginWorkbench } from "../features/plugin-ui/PluginWorkbench";
import { ConnectorWorkbench } from "../features/settings/connectors/ConnectorWorkbench";
import { PluginSettingsPage } from "../features/settings/plugins/PluginSettingsPage";
import type { PluginUiDescriptor } from "@anypal/contracts";
import "./workbench.css";
import {
  useRunStreamStore,
  useRunningSessions,
  useSessionRunStream,
  type RunStreamStore,
} from "../features/chat/useRunStreams";
import { useGlobalModel } from "./useGlobalModel";
import { useState, useEffect, useMemo, useRef } from "react";
import { projectLabel } from "../features/projects/project-label";
import { useTranslation } from "react-i18next";
import { PanelProvider } from "../features/panels/PanelProvider";
import { useStableEvent } from "../features/chat/useStableEvent";
import {
  SIDEBAR_COLLAPSE_WIDTH,
  useResponsivePanelVisibility,
} from "../features/panels/useResponsivePanelVisibility";
import { PanelDock } from "../features/panels/PanelDock";
import { WorkspacePanelBridge } from "../features/panels/WorkspacePanelBridge";
import {
  LEFT_SIDEBAR_MIN_WIDTH,
  LEFT_SIDEBAR_DEFAULT_WIDTH,
  leftSidebarWidth,
  leftSidebarDragWidth,
} from "../features/panels/dock-region-resize";
import { PluginUiProvider } from "../features/plugin-ui/PluginUiProvider";
import { scopedUiSession } from "../features/plugin-ui/catalog-refresh";
import { useProjects } from "../features/projects/useProjects";
import {
  OperationErrorCard,
  OperationErrorOverlay,
} from "../features/errors/OperationErrorCard";
import { ProjectPicker } from "../features/projects/ProjectPicker";
import { ComposerProjectPicker } from "../features/projects/ComposerProjectPicker";
import { Sidebar } from "./Sidebar";
import { ConversationList } from "../features/conversations/ConversationList";
import { CommandPalette } from "./CommandPalette";
import { ChatWorkspace } from "../features/chat/ChatWorkspace";
import { HostInjections } from "./HostInjections";
import { useConversations } from "../features/chat/useConversations";
import { conversationApi } from "./conversation-api";
import { useModelProfiles } from "../features/settings/models/useModelProfiles";
import {
  SettingsPage,
  type SettingsSection,
} from "../features/settings/SettingsPage";

import { SettingsContainer } from "../features/settings/SettingsContainer";
import { useSettingsPresentation } from "./settings-presentation";

function StreamingChatWorkspace({
  streamStore,
  ...props
}: Omit<React.ComponentProps<typeof ChatWorkspace>, "streams"> & {
  streamStore: RunStreamStore;
}): React.JSX.Element {
  const sessionId = props.conversation?.id ?? "";
  const stream = useSessionRunStream(streamStore, sessionId);
  const streams = useMemo(
    () => (sessionId ? { [sessionId]: stream } : {}),
    [sessionId, stream],
  );
  return <ChatWorkspace {...props} streams={streams} />;
}

export function App(): React.JSX.Element {
  useBrowserAnnotations();
  const projects = useProjects();
  const account = useWorkspaceAccount();
  const assistants = useAssistants();
  const [assistantOpening, setAssistantOpening] = useState(false);
  const assistantOpenVersion = useRef(0);
  const [mode, setMode] = useState<AssistantMode>(() =>
    localStorage.getItem(`pal:workspace-mode:${account}`) === "assistant"
      ? "assistant"
      : "project",
  );
  const [assistantId, setAssistantId] = useState(
    () => localStorage.getItem(`pal:last-assistant:${account}`) ?? "",
  );
  const assistant =
    assistants.items.find((item) => item.id === assistantId) ??
    assistants.items[0];
  const projectReturn = useRef<
    { projectId: string; scope: string } | undefined
  >(undefined);
  useEffect(() => {
    try {
      const saved = JSON.parse(
        localStorage.getItem(`pal:project-mode-return:${account}`) ?? "null",
      );
      if (
        saved &&
        typeof saved.projectId === "string" &&
        typeof saved.scope === "string"
      )
        projectReturn.current = saved;
    } catch {}
  }, [account]);
  useEffect(() => {
    localStorage.setItem(`pal:workspace-mode:${account}`, mode);
    if (assistant)
      localStorage.setItem(`pal:last-assistant:${account}`, assistant.id);
  }, [mode, assistant?.id, account]);
  const navigationKey = `pal:workspace-scope:${account}`;
  const [scope, setScope] = useState(() => {
    try {
      return localStorage.getItem(navigationKey) || "recent";
    } catch {
      return "recent";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(navigationKey, scope);
    } catch {}
  }, [scope, navigationKey]);
  const initialized = useRef(false);
  useEffect(() => {
    if (!projects.snapshot || initialized.current) return;
    initialized.current = true;
    // Recents is a list filter, not a workspace. Keep the persisted active
    // project so its saved conversation can restore before any explicit navigation.
    if (scope === "recent") return;
    const saved =
      scope === "independent" ||
      projects.snapshot.items.some((item) => item.id === scope)
        ? scope
        : "recent";
    if (
      projects.snapshot.activeId !==
      (saved === "recent" ? "independent" : saved)
    )
      void changeScope(saved);
  }, [projects.snapshot]);
  useEffect(() => {
    if (
      projects.snapshot &&
      !projects.busy &&
      scope !== "recent" &&
      scope !== "independent" &&
      !projects.snapshot.items.some((item) => item.id === scope)
    )
      changeScope("recent");
  }, [projects.snapshot, projects.busy, scope]);
  const changeScope = async (value: string): Promise<boolean> => {
    let selected = false;
    await projects.perform(async () => {
      const result = await window.pal.projects.select(
        value === "recent" ? "independent" : value,
      );
      if (!result.ok) throw Error(result.error.message);
      setScope(value);
      selected = true;
    });
    return selected;
  };
  const [navigation, setNavigation] = useState<{
    projectId?: string;
    target: import("@anypal/contracts").NotificationTarget;
    key: number;
    attention?: boolean | undefined;
  }>();
  async function openAssistant(id: string, fresh = false, projectId?: string) {
    const version = ++assistantOpenVersion.current;
    setAssistantOpening(true);
    try {
      if (mode === "project" && projects.snapshot) {
        projectReturn.current = {
          projectId: projects.snapshot.activeId,
          scope,
        };
        localStorage.setItem(
          `pal:project-mode-return:${account}`,
          JSON.stringify(projectReturn.current),
        );
      }
      const conversation = await assistants.open(id, {
        fresh,
        ...(projectId ? { projectId } : {}),
      });
      if (version !== assistantOpenVersion.current) return;
      if (conversation.projectId !== projects.snapshot?.activeId)
        await projects.perform(async () => {
          const result = await window.pal.projects.select(
            conversation.projectId,
          );
          if (!result.ok) throw new Error(result.error.message);
        });
      if (version !== assistantOpenVersion.current) return;
      setAssistantId(id);
      setMode("assistant");
      setNavigation({
        projectId: conversation.projectId,
        target: { type: "conversation", sessionId: conversation.id },
        key: Date.now(),
      });
    } catch (error) {
      if (version !== assistantOpenVersion.current) return;
      try {
        const current = await assistants.refresh();
        if (
          version !== assistantOpenVersion.current ||
          !current.some((item) => item.id === id)
        )
          return;
      } catch {
        return;
      }
      reportOperationError(error);
    } finally {
      if (version === assistantOpenVersion.current) setAssistantOpening(false);
    }
  }
  async function changeMode(next: AssistantMode) {
    if (next === mode) return;
    if (next === "assistant") {
      // Preserve the project even when the assistant list is still loading or failed.
      if (mode === "project" && projects.snapshot) {
        projectReturn.current = {
          projectId: projects.snapshot.activeId,
          scope,
        };
        localStorage.setItem(
          `pal:project-mode-return:${account}`,
          JSON.stringify(projectReturn.current),
        );
      }
      if (assistant) await openAssistant(assistant.id);
      else setMode("assistant");
      return;
    }
    setMode("project");
    assistantOpenVersion.current++;
    setAssistantOpening(false);
    setNavigation(undefined);
    const previous = projectReturn.current;
    if (
      previous &&
      (previous.projectId === "independent" ||
        projects.snapshot?.items.some((item) => item.id === previous.projectId))
    )
      await projects.perform(async () => {
        const result = await window.pal.projects.select(previous.projectId);
        if (!result.ok) throw new Error(result.error.message);
        setScope(previous.scope);
        const previousSession = localStorage.getItem(
          `pal:last-conversation:${JSON.stringify([account, previous.projectId])}`,
        );
        if (previousSession)
          setNavigation({
            projectId: previous.projectId,
            target: { type: "conversation", sessionId: previousSession },
            key: Date.now(),
          });
      });
  }
  useEffect(() => {
    if (
      assistants.loading ||
      assistants.loadError ||
      !assistantId ||
      assistants.items.some((item) => item.id === assistantId)
    )
      return;
    setAssistantId(assistant?.id ?? "");
    if (mode === "assistant") {
      assistantOpenVersion.current++;
      setAssistantOpening(false);
      setNavigation(undefined);
    }
  }, [
    assistantId,
    assistant?.id,
    assistants.items,
    assistants.loading,
    assistants.loadError,
    mode,
  ]);
  useEffect(() => {
    if (mode === "assistant" && assistant && !navigation)
      void openAssistant(assistant.id);
  }, [mode, assistant?.id, navigation]);
  useEffect(() => {
    if (navigation?.target.type !== "conversation") return;
    let alive = true;
    void conversationApi
      .get(navigation.target.sessionId as import("@anypal/contracts").SessionId)
      .then((conversation) => {
        if (!alive || !conversation) return;
        if (conversation.assistant) {
          setAssistantId(conversation.assistant.id);
          setMode("assistant");
        } else setMode("project");
      })
      .catch(reportOperationError);
    return () => {
      alive = false;
    };
  }, [navigation?.key]);
  useEffect(
    () =>
      window.pal.surfaces.onOpenConversation((value) => {
        void (async () => {
          if (value.projectId !== projects.snapshot?.activeId)
            await projects.perform(async () => {
              const result = await window.pal.projects.select(value.projectId);
              if (!result.ok) throw Error(result.error.message);
            });
          setNavigation({
            projectId: value.projectId,
            target: { type: "conversation", sessionId: value.sessionId },
            key: Date.now(),
          });
          if (scope !== "recent" && value.projectId) setScope(value.projectId);
        })();
      }),
    [projects.snapshot?.activeId, scope],
  );
  useEffect(
    () =>
      window.pal.notifications.onNavigate((value) => {
        void (async () => {
          if (
            value.projectId &&
            value.projectId !== projects.snapshot?.activeId
          )
            await projects.perform(async () => {
              const result = await window.pal.projects.select(value.projectId!);
              if (!result.ok) throw Error(result.error.message);
            });
          setNavigation({ ...value, key: Date.now() });
          if (scope !== "recent" && value.projectId) setScope(value.projectId);
        })();
      }),
    [projects.snapshot?.activeId, scope],
  );
  if (!projects.snapshot)
    return (
      <main className="shell">
        {projects.error ? (
          <OperationErrorCard
            cause={projects.error}
            onRetry={() => void projects.perform(async () => {})}
          />
        ) : (
          <p role="status">PAL…</p>
        )}
      </main>
    );
  return (
    <>
      <OperationErrorOverlay />
      <ProjectApp
        mode={mode}
        assistantOpening={assistantOpening}
        onModeChange={(value) => {
          void changeMode(value);
        }}
        assistants={assistants}
        assistant={mode === "assistant" ? assistant : undefined}
        onSelectAssistant={(id) => {
          void openAssistant(id);
        }}
        onNewAssistantChat={(id = assistant?.id) =>
          id ? openAssistant(id, true) : Promise.resolve()
        }
        projectId={projects.snapshot.activeId}
        projectBusy={projects.busy}
        scope={scope}
        projectItems={projects.snapshot.items}
        onScopeChange={changeScope}
        onOpenConversation={(item, attention) => {
          void (async () => {
            if (item.projectId !== projects.snapshot?.activeId)
              await projects.perform(async () => {
                const result = await window.pal.projects.select(item.projectId);
                if (!result.ok) throw Error(result.error.message);
              });
            setNavigation({
              projectId: item.projectId,
              target: { type: "conversation", sessionId: item.id },
              key: Date.now(),
              attention,
            });
            if (scope !== "recent") setScope(item.projectId);
          })();
        }}
        navigation={navigation}
        projectSelector={(variant) => (
          <ComposerProjectPicker
            variant={variant}
            onProjectAdded={setScope}
            snapshot={projects.snapshot!}
            busy={projects.busy}
            perform={projects.perform}
            onSelectProject={(value) =>
              mode === "assistant" && assistant
                ? void openAssistant(assistant.id, false, value)
                : void changeScope(value)
            }
          />
        )}
        picker={(renderConversations, onNew, conversationItems) => (
          <ProjectPicker
            conversations={conversationItems}
            revealKey={navigation?.key}
            onProjectAdded={setScope}
            snapshot={projects.snapshot!}
            selectedProject={
              projects.snapshot?.activeId === "independent"
                ? undefined
                : projects.snapshot?.activeId
            }
            onSelectProject={changeScope}
            busy={projects.busy}
            perform={projects.perform}
            renderConversations={renderConversations}
            onNew={onNew}
          />
        )}
      />
    </>
  );
}
function ProjectApp({
  assistantOpening,
  mode,
  onModeChange,
  assistants,
  assistant,
  onSelectAssistant,
  onNewAssistantChat,
  scope,
  projectItems,
  onScopeChange,
  onOpenConversation,
  projectId,
  projectBusy,
  picker,
  projectSelector,
  navigation,
}: {
  assistantOpening: boolean;
  mode: AssistantMode;
  onModeChange: (mode: AssistantMode) => void;
  assistants: AssistantsController;
  assistant?: AssistantSummary | undefined;
  onSelectAssistant: (id: string) => void;
  onNewAssistantChat: (id?: string) => Promise<void>;
  scope: string;
  projectItems: import("@anypal/contracts").ProjectSnapshot["items"];
  onScopeChange: (value: string) => Promise<boolean>;
  onOpenConversation: (
    item: import("@anypal/contracts").ConversationSummary,
    attention?: boolean,
  ) => void;
  projectId: string;
  projectBusy: boolean;
  picker: (
    renderConversations: (
      id: string,
      request?: { action: "archive" | "hidden" | "select"; key: number },
    ) => React.ReactNode,
    onNew: (id: string) => void,
    items: readonly import("@anypal/contracts").ConversationSummary[],
  ) => React.ReactNode;
  projectSelector: (variant: "inline" | "composer") => React.ReactNode;
  navigation?:
    | {
        projectId?: string;
        target: import("@anypal/contracts").NotificationTarget;
        key: number;
        attention?: boolean | undefined;
      }
    | undefined;
}): React.JSX.Element {
  const listProjects = useMemo(
    () => [...projectItems.map((item) => item.id), "independent"],
    [projectItems],
  );
  const conversations = useConversations(projectId, listProjects, assistant);
  const completedNavigation = useRef<number | undefined>(undefined);
  if (
    navigation?.target.type === "conversation" &&
    navigation.target.sessionId === conversations.active?.id
  )
    completedNavigation.current = navigation.key;
  const conversationNavigationPending =
    navigation?.target.type === "conversation" &&
    completedNavigation.current !== navigation.key;
  const uiSessionId = scopedUiSession(projectId, conversations.active);
  const api = useModelProfiles();
  const assistantTasks = useAssistantTasks(assistants.items);
  const { t: assistantText } = useTranslation("assistants");
  const [workspaceRequest, setWorkspaceRequest] = useState(0);
  const [assistantOverviewOpen, setAssistantOverviewOpen] = useState(
    () => window.innerWidth >= 1000,
  );
  useEffect(() => {
    const compact = window.matchMedia("(max-width: 999px)");
    const collapseOverview = () => {
      if (compact.matches) setAssistantOverviewOpen(false);
    };
    collapseOverview();
    compact.addEventListener("change", collapseOverview);
    return () => compact.removeEventListener("change", collapseOverview);
  }, []);
  const [assistantWorkspaceError, setAssistantWorkspaceError] = useState(false);
  const [pendingAssistantProfile, setPendingAssistantProfile] =
    useState<string>();
  const assistantControls = useAssistantControls({
    assistants,
    active: assistant,
    profiles: api.enabledProfiles,
    projectId,
    sessionId:
      conversations.active?.assistant?.id === assistant?.id
        ? conversations.active?.id
        : undefined,
    onCreated: (created) => onSelectAssistant(created.id),
    onOpenConversation: (conversation) => onOpenConversation(conversation),
    onOpenWorkspace: () => {
      assistantControls.closeProfile();
      setAssistantOverviewOpen(false);
      setAssistantWorkspaceError(false);
      setWorkspaceRequest((value) => value + 1);
    },
    overviewOpen: assistantOverviewOpen,
    onToggleOverview: () => setAssistantOverviewOpen((value) => !value),
  });
  useEffect(() => {
    if (pendingAssistantProfile && assistant?.id === pendingAssistantProfile) {
      assistantControls.openProfile("general");
      setPendingAssistantProfile(undefined);
    }
  }, [assistant?.id, pendingAssistantProfile]);
  const streamStore = useRunStreamStore(conversations.refresh);
  const runningSessions = useRunningSessions(streamStore);
  const [selection, setSelection] = useGlobalModel(api.enabledProfiles);
  const [settingsPage, setSettingsPage] = useState("");
  const { t, i18n } = useTranslation("core");
  const newProject = projectItems.find((item) => item.id === projectId);
  const [sourceTarget, setSourceTarget] = useState<{
    sessionId: string;
    messageId: string;
    key: number;
  }>();
  async function newDraft(targetProject = "independent"): Promise<void> {
    if (projectBusy) return;
    if (mode === "assistant") {
      assistantControls.closeProfile();
      await onNewAssistantChat();
      return;
    }
    if (navigation) completedNavigation.current = navigation.key;
    if (projectId !== targetProject && !(await onScopeChange(targetProject)))
      return;
    conversations.newDraft(targetProject);
    window.dispatchEvent(new Event("pal.conversation-created-draft"));
  }
  useEffect(() => {
    conversations.setArchived(false);
  }, [scope]);
  useEffect(
    () =>
      window.pal.surfaces.onOpenSettings((value) => {
        if (value.page.startsWith("plugin-details:")) {
          setWorkbenchResource(value.page.slice("plugin-details:".length));
          setWorkbench("plugins");
          setSettings(null);
        } else if (value.page.startsWith("host-")) {
          const target = value.page.slice(5);
          const section = target === "models-embedding" ? "models" : target;
          if (
            [
              "general",
              "theme",
              "models",
              "storage",
              "notifications",
              "accounts",
            ].includes(section)
          ) {
            setSettingsPage(target === "models-embedding" ? "embedding" : "");
            setSettings(section as SettingsSection);
          }
        } else {
          setSettingsPage(value.page);
          setSettings(`plugin:${value.id}`);
        }
      }),
    [],
  );
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const preferredPresentation = useSettingsPresentation();
  const [settingsPresentation, setSettingsPresentation] = useState(
    preferredPresentation,
  );
  useEffect(() => {
    if (settings === null) setSettingsPresentation(preferredPresentation);
  }, [settings, preferredPresentation]);
  const pageSettings = settings !== null && settingsPresentation === "page";
  const [workbench, setWorkbench] = useState("home");
  useEffect(() => {
    setSettings(null);
    setWorkbench("home");
    if (mode === "project") assistantControls.closeProfile();
    setAssistantWorkspaceError(false);
    setWorkspaceRequest(0);
  }, [mode, assistant?.id]);
  const [workbenchResource, setWorkbenchResource] = useState<string>();
  const [workbenchError, setWorkbenchError] = useState("");
  const [workbenches, setWorkbenches] = useState<
    readonly (PluginUiDescriptor & { scopeProjectId: string })[]
  >([]);
  useEffect(() => {
    let alive = true,
      generation = 0;
    const refresh = () => {
      const version = ++generation;
      void window.pal.plugins
        .workbenches(projectId, uiSessionId || undefined)
        .then((items) => {
          if (!alive || version !== generation) return;
          const available = items
            .filter(
              (item) =>
                item.slot === "pal.ui.workbench" &&
                (!item.conversationView ||
                  (item.conversationView.placement === "workbench" &&
                    item.scopeProjectId === projectId)),
            )
            .sort(
              (a, b) =>
                (a.workbench?.order ?? 0) - (b.workbench?.order ?? 0) ||
                a.id.localeCompare(b.id),
            );
          setWorkbenches(available);
          setWorkbench((current) =>
            current === "home" ||
            current === "plugins" ||
            current === "connectors" ||
            available.some((item) => item.id === current)
              ? current
              : "home",
          );
        })
        .catch(() => {
          if (alive && version === generation) {
            setWorkbenches([]);
            setWorkbench("home");
          }
        });
    };
    setWorkbenchResource(undefined);
    refresh();
    const unsubscribe = window.pal.plugins.onUiChanged((event) => {
      if (!event.sessionId) refresh();
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [projectId, uiSessionId]);
  const [sidebarWorkbenchIds, moveWorkbench] = useWorkbenchPlacement();
  const railWorkbenches = workbenches.filter(
    (item) => !sidebarWorkbenchIds.includes(item.id),
  );
  const sidebarWorkbenches = sidebarWorkbenchIds.flatMap((id) => {
    const item = workbenches.find((entry) => entry.id === id);
    return item ? [item] : [];
  });
  const sidebarPlugins = sidebarWorkbenchIds.includes("plugins");
  const sidebarConnectors = sidebarWorkbenchIds.includes("connectors");
  const mergedNavigation =
    sidebarPlugins && sidebarConnectors && railWorkbenches.length === 0;
  const hasSidebarNavigation =
    sidebarPlugins || sidebarConnectors || sidebarWorkbenches.length > 0;
  const moveWorkbenchNavigation = (
    id: string,
    sidebar: boolean,
    target?: string,
    edge?: SidebarDropEdge,
  ) => {
    if (
      !["plugins", "connectors"].includes(id) &&
      !workbenches.some((item) => item.id === id)
    )
      return;
    moveWorkbench(id, sidebar, target, edge);
    if (sidebar) setSidebarCollapsed(false);
  };
  const openWorkbenchNavigation = (id: string) => {
    setWorkbench(id);
    if (["plugins", "connectors"].includes(id)) setWorkbenchResource(undefined);
    setSettings(null);
  };
  const activeWorkbench = workbenches.find((item) => item.id === workbench);
  const pluginsPage = workbench === "plugins" && !pageSettings;
  const connectorsPage = workbench === "connectors" && !pageSettings;
  const builtinWorkbenchPage = pluginsPage || connectorsPage;
  type Route = {
    projectId: string;
    workbench: string;
    resource: string | undefined;
    settings: SettingsSection | null;
    sessionId: string | undefined;
  };
  const history = useRef<{ entries: Route[]; index: number; replay?: Route }>({
    entries: [],
    index: -1,
  });
  const crossProjectReplay = useRef<Route | undefined>(undefined);
  const route: Route = {
    projectId,
    workbench,
    resource: workbenchResource,
    settings,
    sessionId: conversations.active?.id,
  };
  const routeKey = JSON.stringify(route);
  useEffect(() => {
    const target = crossProjectReplay.current;
    if (!target || target.projectId !== projectId) return;
    if (
      !["home", "plugins", "connectors"].includes(target.workbench) &&
      !workbenches.some((item) => item.id === target.workbench)
    )
      return;
    crossProjectReplay.current = undefined;
    void (async () => {
      if (target.sessionId)
        await conversations.select(
          target.sessionId as import("@anypal/contracts").SessionId,
        );
      else {
        conversations.newDraft();
        window.dispatchEvent(new Event("pal.conversation-created-draft"));
      }
      setWorkbench(target.workbench);
      setWorkbenchResource(target.resource);
      setSettings(target.settings);
    })().catch((cause) => {
      delete history.current.replay;
      setWorkbenchError(String(cause));
    });
  }, [projectId, workbenches]);
  useEffect(() => {
    const state = history.current;
    if (state.replay) {
      if (JSON.stringify(state.replay) !== routeKey) return;
      delete state.replay;
    } else if (JSON.stringify(state.entries[state.index]) !== routeKey) {
      state.entries = [...state.entries.slice(0, state.index + 1), route].slice(
        -100,
      );
      state.index = state.entries.length - 1;
    }
    window.dispatchEvent(
      new CustomEvent("pal.navigation-state", {
        detail: {
          back: state.index > 0,
          forward: state.index < state.entries.length - 1,
          sidebar: settings === null && workbench === "home",
        },
      }),
    );
  }, [routeKey]);
  useEffect(() => {
    const move = (delta: number) => {
      const state = history.current,
        index = state.index + delta,
        target = state.entries[index];
      if (!target || state.replay) return;
      state.index = index;
      state.replay = target;
      void (async () => {
        if (target.projectId !== projectId) {
          crossProjectReplay.current = target;
          const result = await window.pal.projects.select(target.projectId);
          if (!result.ok) throw Error(result.error.message);
          return;
        }
        if (target.sessionId) {
          const source = await conversationApi.get(
            target.sessionId as import("@anypal/contracts").SessionId,
          );
          if (!source || source.deletedAt) throw Error("对话不可用");
          await conversations.select(source.id);
        } else {
          conversations.newDraft();
          window.dispatchEvent(new Event("pal.conversation-created-draft"));
        }
        setWorkbench(target.workbench);
        setWorkbenchResource(target.resource);
        setSettings(target.settings);
      })().catch((cause) => {
        delete state.replay;
        crossProjectReplay.current = undefined;
        setWorkbenchError(String(cause));
      });
    };
    const back = () => move(-1),
      forward = () => move(1);
    window.addEventListener("pal.navigate-back", back);
    window.addEventListener("pal.navigate-forward", forward);
    return () => {
      window.removeEventListener("pal.navigate-back", back);
      window.removeEventListener("pal.navigate-forward", forward);
    };
  }, [
    projectId,
    conversations.select,
    conversations.newDraft,
    onOpenConversation,
  ]);
  const consumedNavigation = useRef<number | undefined>(undefined);
  const [attentionTarget, setAttentionTarget] = useState<{
    sessionId: string;
    key: number;
  }>();
  const [sidebarManuallyCollapsed, setSidebarManuallyCollapsed] =
    useState(false);
  const [sidebarDragWidth, setSidebarDragWidth] = useState<number | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    leftSidebarWidth(
      Number(localStorage.getItem("pal.sidebar.width")) ||
        LEFT_SIDEBAR_DEFAULT_WIDTH,
    ),
  );
  const shellRef = useRef<HTMLDivElement>(null);
  const [shellWidth, setShellWidth] = useState(Infinity);
  useEffect(() => {
    const element = shellRef.current?.querySelector<HTMLElement>(".shell");
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setShellWidth(element.getBoundingClientRect().width),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const visibleSidebarWidth = leftSidebarWidth(sidebarWidth, shellWidth);
  const sidebarVisibility = useResponsivePanelVisibility(
    !sidebarManuallyCollapsed,
    shellWidth <= SIDEBAR_COLLAPSE_WIDTH,
  );
  const sidebarCollapsed = !sidebarVisibility.visible;
  const setSidebarCollapsed = useStableEvent(
    (value: boolean | ((current: boolean) => boolean)) => {
      const collapsed =
        typeof value === "function" ? value(sidebarCollapsed) : value;
      setSidebarManuallyCollapsed(collapsed);
      if (!collapsed) sidebarVisibility.reveal();
    },
  );
  useEffect(() => {
    localStorage.setItem("pal.sidebar.width", String(sidebarWidth));
  }, [sidebarWidth]);
  const unread = useConversationUnread();
  const unreadCount = conversations.items.filter(
    (item) =>
      unread.has(item.id) && !item.archived && !item.hidden && !item.deletedAt,
  ).length;
  useEffect(() => {
    void window.pal.desktopShell.setUnreadCount(unreadCount).catch((error) => {
      console.warn("Taskbar unread sync failed", error);
    });
  }, [unreadCount]);
  useConversationReadTracking(
    !settings && !activeWorkbench && !builtinWorkbenchPage
      ? conversations.active?.id
      : undefined,
  );
  useEffect(() => {
    void window.pal.notifications.context({
      projectId,
      ...(settings === null &&
      !activeWorkbench &&
      !builtinWorkbenchPage &&
      conversations.active?.id
        ? { sessionId: conversations.active.id }
        : {}),
    });
  }, [
    projectId,
    conversations.active?.id,
    settings,
    activeWorkbench,
    builtinWorkbenchPage,
  ]);
  useEffect(() => {
    if (
      !navigation ||
      (navigation.projectId && navigation.projectId !== projectId)
    )
      return;
    if (consumedNavigation.current === navigation.key) return;
    consumedNavigation.current = navigation.key;
    if (navigation.target.type === "settings") {
      if (navigation.target.section === "plugins") {
        setWorkbenchResource(undefined);
        setWorkbench("plugins");
        setSettings(null);
      } else {
        setSettings(navigation.target.section);
      }
      return;
    }
    const target = navigation.target;
    setAttentionTarget(
      navigation.attention
        ? { sessionId: target.sessionId, key: navigation.key }
        : undefined,
    );
    setWorkbench("home");
    setSettings(null);
    setSourceTarget(undefined);
    void conversations.select(
      target.sessionId as import("@anypal/contracts").SessionId,
    );
    if (target.type === "panel")
      window.dispatchEvent(
        new CustomEvent("pal.notification-panel", { detail: target }),
      );
  }, [navigation, projectId]);
  useEffect(() => {
    const toggleSidebar = () => setSidebarCollapsed((value) => !value);
    const newConversation = () => {
      setWorkbench("home");
      setSourceTarget(undefined);
      newDraft();
      setSettings(null);
    };
    const openSettings = (event: Event) => {
      const pluginId = (event as CustomEvent<{ pluginId?: string }>).detail
        ?.pluginId;
      setSettings(pluginId ? `plugin:${pluginId}` : "general");
    };
    window.addEventListener("pal.toggle-sidebar", toggleSidebar);
    window.addEventListener("pal.new-conversation", newConversation);
    window.dispatchEvent(new Event("pal.shell-ready"));
    window.addEventListener("pal.open-settings", openSettings);
    return () => {
      window.removeEventListener("pal.toggle-sidebar", toggleSidebar);
      window.removeEventListener("pal.new-conversation", newConversation);
      window.removeEventListener("pal.open-settings", openSettings);
    };
  }, [conversations.newDraft, scope, projectId, onScopeChange]);
  const sidebarVisible =
    !pageSettings &&
    !(sidebarCollapsed && sidebarDragWidth === null) &&
    (mergedNavigation ||
      hasSidebarNavigation ||
      !(activeWorkbench || builtinWorkbenchPage));
  const showActivityBar =
    !sidebarVisible || (mode === "project" && !mergedNavigation);
  return (
    <div
      ref={shellRef}
      className={`application-layout${mode === "assistant" ? " assistant-layout" : ""}${mergedNavigation && sidebarVisible ? " navigation-merged" : ""}${hasSidebarNavigation ? " navigation-docked" : ""}`}
    >
      {showActivityBar && (
        <ActivityBar
          tasks={<PublicTasks additionalSource={assistantTasks} />}
          accountMenu={
            <AccountMenu
              projectId={projectId}
              sessionId={uiSessionId}
              onSettings={setSettings}
            />
          }
          hasUnread={unreadCount > 0}
          showNotifications={!sidebarVisible}
          items={mode === "project" ? railWorkbenches : []}
          showPlugins={mode === "project" && !sidebarPlugins}
          showConnectors={mode === "project" && !sidebarConnectors}
          onMove={moveWorkbenchNavigation}
          active={settings ? "settings" : workbench}
          onHome={() => {
            setSidebarCollapsed(false);
            setWorkbench("home");
            setSettings(null);
          }}
          onSettings={() => setSettings("general")}
          onPlugins={() => {
            setWorkbenchResource(undefined);
            setWorkbench("plugins");
            setSettings(null);
          }}
          onWorkbench={(id) => {
            setWorkbench(id);
            setSettings(null);
          }}
        />
      )}
      <ChatApp
        sidebarWidth={sidebarDragWidth ?? visibleSidebarWidth}
        className={`shell${sidebarCollapsed && sidebarDragWidth === null ? " sidebar-collapsed" : ""}${sidebarDragWidth !== null ? " sidebar-dragging" : ""}${activeWorkbench || pageSettings || builtinWorkbenchPage ? " workbench-mode" : ""}${pageSettings ? " settings-page-mode" : ""}`}
        sidebar={
          <Sidebar
            contributionsEnabled={mode === "project"}
            newLabel={
              mode === "assistant" ? assistantText("newChat") : undefined
            }
            modeControl={
              <AssistantModeSwitch
                value={mode}
                onChange={onModeChange}
                labels={{
                  label: assistantText("mode"),
                  project: assistantText("projects"),
                  assistant: assistantText("assistants"),
                }}
              />
            }
            content={
              mode === "assistant" ? (
                <AssistantList
                  items={assistants.items.map((item) => ({
                    ...item,
                    description: item.prompt.trim().split(/\r?\n/)[0] ?? "",
                  }))}
                  activeId={assistant?.id ?? null}
                  onSelect={(id) => {
                    setPendingAssistantProfile(undefined);
                    assistantControls.closeProfile();
                    onSelectAssistant(id);
                  }}
                  onCreate={assistantControls.openCreate}
                  onNewConversation={(id) => {
                    setPendingAssistantProfile(undefined);
                    assistantControls.closeProfile();
                    setSourceTarget(undefined);
                    setWorkbench("home");
                    setSettings(null);
                    void onNewAssistantChat(id);
                  }}
                  conversations={assistantControls.history}
                  activeConversationId={conversations.active?.id}
                  conversationsLoading={assistantControls.historyLoading}
                  conversationsError={
                    assistantControls.historyFailed
                      ? assistantText("historyFailed")
                      : undefined
                  }
                  onRetryConversations={() => {
                    void assistantControls.refreshHistory();
                  }}
                  onSelectConversation={(id) => {
                    const entry = assistantControls.history.find(
                      (item) => item.id === id,
                    );
                    if (!entry) return;
                    setPendingAssistantProfile(undefined);
                    assistantControls.closeProfile();
                    setSourceTarget(undefined);
                    onOpenConversation(entry);
                  }}
                  onOpenProfile={(id) => {
                    const item = assistants.items.find(
                      (entry) => entry.id === id,
                    );
                    if (!item) return;
                    if (id === assistant?.id)
                      assistantControls.openProfile("general");
                    else {
                      setPendingAssistantProfile(id);
                      onSelectAssistant(id);
                    }
                  }}
                  busy={assistants.busy}
                  loading={assistants.loading}
                  error={
                    assistants.loadError
                      ? assistantText("loadFailed")
                      : undefined
                  }
                  onRetry={() => {
                    void assistants.refresh().catch(() => {});
                  }}
                  labels={{
                    title: assistantText("assistants"),
                    create: assistantText("create"),
                    empty: assistantText("empty"),
                    loading: assistantText("loading"),
                    retry: assistantText("retry"),
                    profile: assistantText("profile"),
                    newConversation: assistantText("newChat"),
                    conversations: assistantText("history"),
                    emptyConversations: assistantText("noHistory"),
                    showMore: assistantText("showMoreChats"),
                    showLess: assistantText("showFewerChats"),
                  }}
                />
              ) : undefined
            }
            projectId={projectId}
            sessionId={conversations.active?.id ?? ""}
            showNotifications={sidebarVisible}
            navigation={
              mode === "project" ? (
                <WorkbenchDropZone
                  className="app-sidebar-workbenches"
                  sidebar
                  onMove={moveWorkbenchNavigation}
                >
                  {sidebarWorkbenchIds
                    .filter(
                      (id) =>
                        ["plugins", "connectors"].includes(id) ||
                        workbenches.some((item) => item.id === id),
                    )
                    .map((id) => (
                      <WorkbenchEntry
                        key={id}
                        builtinId={
                          id === "connectors" ? "connectors" : "plugins"
                        }
                        item={workbenches.find((item) => item.id === id)}
                        active={settings ? "settings" : workbench}
                        sidebar
                        onOpen={openWorkbenchNavigation}
                        onMove={moveWorkbenchNavigation}
                      />
                    ))}
                </WorkbenchDropZone>
              ) : undefined
            }
            footer={
              mergedNavigation || mode === "assistant" ? (
                <div className="app-sidebar-navigation-footer">
                  <AccountMenu
                    expanded
                    projectId={projectId}
                    sessionId={uiSessionId}
                    onSettings={setSettings}
                  />
                  <PublicTasks additionalSource={assistantTasks} />
                  <AppUpdateEntry />
                </div>
              ) : undefined
            }
            onAttention={(id) => {
              const item = conversations.items.find((item) => item.id === id);
              if (item) onOpenConversation(item, true);
            }}
            busy={projectBusy}
            onCollapse={() => setSidebarCollapsed(true)}
            resetKey={conversations.draftGeneration}
            projectLabels={Object.fromEntries(
              projectItems.map((item) => [item.id, projectLabel(item, t)]),
            )}
            projects={picker(
              (id, request) => (
                <ConversationList
                  allItems={conversations.items}
                  projectLabels={Object.fromEntries(
                    projectItems.map((item) => [
                      item.id,
                      projectLabel(item, t),
                    ]),
                  )}
                  managementRequest={request}
                  onAttention={(selectedId) => {
                    const item = conversations.items.find(
                      (item) => item.id === selectedId,
                    );
                    if (item) onOpenConversation(item, true);
                  }}
                  compact
                  initialLimit={5}
                  scopeKey={id}
                  scopeLabel={t("navigation.projectWork")}
                  items={conversations.items.filter(
                    (item) =>
                      (id === "__merged_projects__"
                        ? item.projectId !== "independent"
                        : item.projectId === id) &&
                      !item.hidden &&
                      !item.archived &&
                      !item.deletedAt,
                  )}
                  activeId={
                    settings !== null ? undefined : conversations.active?.id
                  }
                  archived={false}
                  onArchiveView={() => {}}
                  onSelect={(selectedId) => {
                    const item = conversations.items.find(
                      (item) => item.id === selectedId,
                    );
                    if (item) onOpenConversation(item);
                  }}
                  onUpdate={conversations.update}
                  onDelete={conversations.remove}
                />
              ),
              (id) => {
                setSourceTarget(undefined);
                void newDraft(id);
                setSettings(null);
              },
              conversations.items,
            )}
            items={conversations.items}
            activeId={conversations.active?.id}
            settingsOpen={settings !== null || workbench !== "home"}
            archived={conversations.archived}
            onArchiveView={conversations.setArchived}
            onUpdate={conversations.update}
            onDelete={conversations.remove}
            newProjectLabel={
              mode === "project" && newProject
                ? projectLabel(newProject, t)
                : undefined
            }
            onNew={() => {
              setSourceTarget(undefined);
              void newDraft(projectId);
              setWorkbench("home");
              setSettings(null);
            }}
            onNewIndependent={() => {
              setSourceTarget(undefined);
              void newDraft();
              setWorkbench("home");
              setSettings(null);
            }}
            onSearch={() =>
              window.dispatchEvent(new Event("pal.open-command-palette"))
            }
            onSelect={(id) => {
              setSourceTarget(undefined);
              setAttentionTarget(undefined);
              const item = conversations.items.find((item) => item.id === id);
              if (item && item.projectId !== projectId)
                onOpenConversation(item);
              else void conversations.select(id);
              setWorkbench("home");
              setSettings(null);
            }}
            onSettings={() => setSettings("general")}
          />
        }
      >
        {!sidebarCollapsed &&
          !activeWorkbench &&
          !pageSettings &&
          !builtinWorkbenchPage && (
            <div
              className="sidebar-resize-handle"
              role="separator"
              aria-label={t("navigation.resizeSidebar", {
                defaultValue: "调整侧栏宽度",
              })}
              aria-orientation="vertical"
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                  event.preventDefault();
                  setSidebarWidth((value) => {
                    const next = leftSidebarWidth(
                      leftSidebarWidth(value, shellWidth) +
                        (event.key === "ArrowLeft" ? -16 : 16),
                      shellWidth,
                    );
                    localStorage.setItem("pal.sidebar.width", String(next));
                    return next;
                  });
                }
              }}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                const start = event.clientX;
                const width = visibleSidebarWidth;
                const pointerId = event.pointerId;
                let requested = width;
                const move = (next: PointerEvent) => {
                  if (next.pointerId !== pointerId) return;
                  requested = width + next.clientX - start;
                  setSidebarDragWidth(
                    leftSidebarDragWidth(requested, shellWidth),
                  );
                };
                const end = (next: Event) => {
                  if (
                    next instanceof PointerEvent &&
                    next.pointerId !== pointerId
                  )
                    return;
                  if (next.type === "pointerup") {
                    setSidebarCollapsed(
                      requested <= LEFT_SIDEBAR_MIN_WIDTH / 2,
                    );
                    if (requested > LEFT_SIDEBAR_MIN_WIDTH / 2)
                      setSidebarWidth(leftSidebarWidth(requested, shellWidth));
                  }
                  setSidebarDragWidth(null);
                  window.removeEventListener("pointermove", move);
                  window.removeEventListener("pointerup", end);
                  window.removeEventListener("pointercancel", end);
                  window.removeEventListener("blur", end);
                };
                window.addEventListener("pointermove", move);
                window.addEventListener("pointerup", end);
                window.addEventListener("pointercancel", end);
                window.addEventListener("blur", end);
              }}
            />
          )}
        <HostInjections
          projectId={projectId}
          sessionId={
            !pageSettings && workbench === "home"
              ? (conversations.active?.id ?? "")
              : ""
          }
        />
        <div className="content-slot">
          <PluginUiProvider
            projectId={projectId}
            sessionId={uiSessionId}
            openConversation={async (id, messageId) => {
              const source = await conversationApi
                .get(id as import("@anypal/contracts").SessionId)
                .catch(() => null);
              if (!source || source.projectId !== projectId || source.deletedAt)
                return false;
              if (source.delegationSource) {
                window.dispatchEvent(
                  new CustomEvent("pal.open-child", {
                    detail: { sessionId: source.id },
                  }),
                );
                return true;
              }
              if (
                messageId &&
                !source.messages.some((message) => message.id === messageId)
              )
                return false;
              await conversations.select(source.id);
              setSourceTarget(
                messageId
                  ? { sessionId: id, messageId, key: Date.now() }
                  : undefined,
              );
              setSettings(null);
              setWorkbench("home");
              return true;
            }}
          >
            <PanelProvider
              ensureSession={conversations.ensureSession}
              shellWidth={shellWidth}
              sidebarVisible={sidebarVisible}
            >
              <CommandPalette
                projectIds={[
                  ...projectItems.map((item) => item.id),
                  "independent",
                ]}
                projectLabels={Object.fromEntries(
                  projectItems.map((item) => [item.id, projectLabel(item, t)]),
                )}
                onConversation={onOpenConversation}
                projectId={projectId}
                sessionId={conversations.active?.id ?? ""}
                workbenches={workbenches}
                onWorkbench={(id) => {
                  setWorkbenchResource(undefined);
                  setWorkbench(id);
                  setSettings(null);
                }}
                commands={[
                  {
                    id: "builtin.new",
                    title: t("conversation.new"),
                    category: t("navigation.conversations"),
                    keywords: ["new", "chat", "新建"],
                    kind: "action",
                    run: () => {
                      setWorkbench("home");
                      setSettings(null);
                      newDraft();
                    },
                  },
                  {
                    id: "builtin.settings",
                    title: t("navigation.settings"),
                    category: t("navigation.settings"),
                    keywords: ["settings", "preferences", "设置"],
                    kind: "navigation",
                    run: () => setSettings("general"),
                  },
                  {
                    id: "builtin.plugins",
                    title: t("plugins.title"),
                    category: t("navigation.settings"),
                    keywords: ["plugins", "extensions", "插件"],
                    kind: "navigation",
                    run: () => {
                      setWorkbenchResource(undefined);
                      setWorkbench("plugins");
                      setSettings(null);
                    },
                  },
                  {
                    id: "builtin.connectors",
                    title: i18n.language.startsWith("zh")
                      ? "连接器"
                      : "Connectors",
                    category: t("navigation.conversations"),
                    keywords: ["connectors", "mcp", "连接器"],
                    kind: "navigation",
                    run: () => openWorkbenchNavigation("connectors"),
                  },
                  {
                    id: "builtin.home",
                    title: i18n.language.startsWith("zh")
                      ? "返回对话"
                      : "Go to conversations",
                    category: t("navigation.conversations"),
                    keywords: ["home", "conversation", "对话"],
                    kind: "navigation",
                    run: () => {
                      setWorkbench("home");
                      setSettings(null);
                    },
                  },
                  {
                    id: "builtin.sidebar",
                    title: i18n.language.startsWith("zh")
                      ? "切换侧边栏"
                      : "Toggle sidebar",
                    category: i18n.language.startsWith("zh") ? "视图" : "View",
                    keywords: ["sidebar", "toggle", "侧边栏"],
                    kind: "action",
                    run: () => setSidebarCollapsed((value) => !value),
                  },
                  ...projectItems.map((item) => ({
                    id: `builtin.project.${item.id}`,
                    title: i18n.language.startsWith("zh")
                      ? `打开项目：${projectLabel(item, t)}`
                      : `Open project: ${projectLabel(item, t)}`,
                    category: i18n.language.startsWith("zh")
                      ? "项目"
                      : "Projects",
                    keywords: [item.name, item.path, "project", "项目"],
                    kind: "navigation" as const,
                    run: () => {
                      onScopeChange(item.id);
                      setWorkbench("home");
                      setSettings(null);
                    },
                  })),
                ]}
              />
              <div
                className="workbench-home"
                hidden={
                  (!!activeWorkbench &&
                    activeWorkbench.conversationView?.placement !==
                      "workbench") ||
                  builtinWorkbenchPage ||
                  pageSettings ||
                  (mode === "assistant" && assistantControls.profileOpen)
                }
              >
                <PanelDock>
                  <div className="workbench-chat">
                    <StreamingChatWorkspace
                      conversationPending={
                        projectBusy ||
                        assistantOpening ||
                        conversationNavigationPending ||
                        (mode === "assistant" &&
                          (!assistant ||
                            conversations.active?.assistant?.id !==
                              assistant.id))
                      }
                      assistant={assistant}
                      assistantActions={
                        assistant ? assistantControls.header : undefined
                      }
                      assistantWelcomeActions={assistantControls.welcomeActions}
                      projectName={
                        Object.fromEntries(
                          projectItems.map((item) => [
                            item.id,
                            projectLabel(item, t),
                          ]),
                        )[conversations.active?.projectId ?? ""]
                      }
                      workbenchView={
                        activeWorkbench?.conversationView?.placement ===
                        "workbench"
                          ? activeWorkbench
                          : undefined
                      }
                      workbenchBusy={
                        !!activeWorkbench?.conversationView &&
                        conversations.items.some(
                          (item) =>
                            item.projectId === projectId &&
                            runningSessions.has(item.id),
                        )
                      }
                      onOpenConversation={async (id) => {
                        await conversations.select(id);
                      }}
                      onOpenScheduledTask={(source) => {
                        void (async () => {
                          const available =
                            await window.pal.plugins.workbenches(
                              source.projectId,
                            );
                          const descriptor = available.find(
                            (item) =>
                              item.id === source.workbenchId &&
                              item.owner === source.owner,
                          );
                          if (!descriptor)
                            throw new Error(
                              t("conversation.scheduledUnavailable"),
                            );
                          setWorkbenches((items) => [
                            ...items.filter(
                              (item) => item.id !== descriptor.id,
                            ),
                            descriptor,
                          ]);
                          setWorkbenchResource(source.taskId);
                          setWorkbench(descriptor.id);
                          setSettings(null);
                          setWorkbenchError("");
                        })().catch((cause) => setWorkbenchError(String(cause)));
                      }}
                      onRefresh={conversations.refresh}
                      onBranch={(id, content) =>
                        conversations.fork(id, content, selection)
                      }
                      onOpenBranchSource={async (origin) => {
                        const source = await conversationApi.get(
                          origin.sessionId,
                        );
                        if (
                          !source ||
                          source.projectId !== projectId ||
                          !source.messages.some(
                            (message) => message.id === origin.messageId,
                          )
                        )
                          throw new Error(
                            t("conversation.branchSourceUnavailable"),
                          );
                        await conversations.select(source.id);
                        setSourceTarget({
                          sessionId: source.id,
                          messageId: origin.messageId,
                          key: Date.now(),
                        });
                      }}
                      onNewConversation={
                        activeWorkbench?.conversationView?.placement ===
                        "workbench"
                          ? conversations.newDraft
                          : newDraft
                      }
                      projectId={projectId}
                      projectSelector={
                        mode === "project" ? projectSelector : undefined
                      }
                      sourceTarget={sourceTarget}
                      attentionTarget={attentionTarget}
                      streamStore={streamStore}
                      conversation={
                        !(mode === "assistant" && !assistant) &&
                        conversations.active?.projectId === projectId
                          ? conversations.active
                          : null
                      }
                      draftGeneration={conversations.draftGeneration}
                      selectionGeneration={conversations.selectionGeneration}
                      profiles={api.enabledProfiles}
                      selection={selection}
                      onSelection={setSelection}
                      onSend={conversations.send}
                      onOpenSettings={() => setSettings("models")}
                    />
                  </div>
                  {mode === "assistant" &&
                    assistant &&
                    assistantOverviewOpen && (
                      <div className="assistant-overview-slot">
                        {assistantControls.overview}
                      </div>
                    )}
                </PanelDock>
              </div>
              {mode === "assistant" &&
                !pageSettings &&
                workbench === "home" &&
                assistantControls.profile}
              <WorkspacePanelBridge
                request={workspaceRequest}
                path={
                  mode === "assistant" ? assistant?.workspacePath : undefined
                }
                label={assistantText("workspace")}
                onUnavailable={() => setAssistantWorkspaceError(true)}
              />
              {mode === "assistant" && assistantWorkspaceError && (
                <div className="assistant-workspace-error" role="alert">
                  <span>{assistantText("workspaceUnavailable")}</span>
                  <Button onClick={() => openWorkbenchNavigation("plugins")}>
                    {t("plugins.title")}
                  </Button>
                </div>
              )}
              {pluginsPage && (
                <main
                  className="plugins-workbench"
                  aria-label={t("plugins.title")}
                >
                  <PluginSettingsPage
                    key={`${projectId}:${conversations.active?.id ?? ""}:${workbenchResource ?? ""}`}
                    initialPluginId={workbenchResource}
                    projectId={projectId}
                    sessionId={conversations.active?.id}
                  />
                </main>
              )}
              {connectorsPage && (
                <ConnectorWorkbench
                  projectId={projectId}
                  sessionId={uiSessionId}
                />
              )}
              {settings !== null && (
                <SettingsContainer
                  presentation={settingsPresentation}
                  onClose={() => setSettings(null)}
                >
                  <SettingsPage
                    initialPage={settingsPage}
                    projectId={projectId}
                    section={settings}
                    sessionId={conversations.active?.id}
                    onSectionChange={(section) => {
                      setSettingsPage("");
                      setSettings(section);
                    }}
                    onBack={() => setSettings(null)}
                    profiles={api.profiles}
                    onProfilesChanged={api.refresh}
                  />
                </SettingsContainer>
              )}
              {activeWorkbench &&
                activeWorkbench.conversationView?.placement !== "workbench" &&
                !pageSettings && (
                  <PluginWorkbench
                    key={`${activeWorkbench.scopeProjectId}:${activeWorkbench.id}`}
                    descriptor={activeWorkbench}
                    projectId={activeWorkbench.scopeProjectId}
                    resource={workbenchResource}
                  />
                )}
              {workbenchError && (
                <p className="run-error" role="alert">
                  {workbenchError}
                </p>
              )}
              {assistantControls.dialogs}
            </PanelProvider>
          </PluginUiProvider>
          {(api.error || conversations.error) && (
            <p role="alert" className="app-error">
              {api.error || conversations.error}
              {!api.error && conversations.error && (
                <Button
                  onClick={() => {
                    if (
                      conversationNavigationPending &&
                      navigation?.target.type === "conversation"
                    )
                      void conversations.select(
                        navigation.target
                          .sessionId as import("@anypal/contracts").SessionId,
                      );
                    else void conversations.retryRefresh();
                  }}
                >
                  {t("conversation.retryRefresh")}
                </Button>
              )}
            </p>
          )}
        </div>
      </ChatApp>
    </div>
  );
}
