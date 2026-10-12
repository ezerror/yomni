import { ChatApp } from "@modera/ui";
import { ActivityBar } from "./ActivityBar";
import { PluginWorkbench } from "../features/plugin-ui/PluginWorkbench";
import { PluginSettingsPage } from "../features/settings/plugins/PluginSettingsPage";
import type { PluginUiDescriptor } from "@modera/contracts";
import "./workbench.css";
import { useRunStreams } from "../features/chat/useRunStreams";
import { useGlobalModel } from "./useGlobalModel";
import { useState, useEffect, useMemo, useRef } from "react";
import { projectLabel } from "../features/projects/project-label";
import { useTranslation } from "react-i18next";
import { PanelProvider } from "../features/panels/PanelProvider";
import { PanelDock } from "../features/panels/PanelDock";
import { PluginUiProvider } from "../features/plugin-ui/PluginUiProvider";
import { useProjects } from "../features/projects/useProjects";
import { ProjectPicker } from "../features/projects/ProjectPicker";
import { ComposerProjectPicker } from "../features/projects/ComposerProjectPicker";
import { Sidebar } from "./Sidebar";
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

export function App(): React.JSX.Element {
  const projects = useProjects();
  const [scope, setScope] = useState("recent");
  const initialized = useRef(false);
  useEffect(() => {
    if (!projects.snapshot || initialized.current) return;
    initialized.current = true;
    if (projects.snapshot.activeId !== "independent") changeScope("recent");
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
      const result = await window.modera.projects.select(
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
    target: import("@modera/contracts").NotificationTarget;
    key: number;
  }>();
  useEffect(
    () =>
      window.modera.surfaces.onOpenConversation((value) => {
        void (async () => {
          if (value.projectId !== projects.snapshot?.activeId)
            await projects.perform(async () => {
              const result = await window.modera.projects.select(
                value.projectId,
              );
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
      window.modera.notifications.onNavigate((value) => {
        void (async () => {
          if (
            value.projectId &&
            value.projectId !== projects.snapshot?.activeId
          )
            await projects.perform(async () => {
              const result = await window.modera.projects.select(
                value.projectId!,
              );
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
        <p role="status">{projects.error || "Modera…"}</p>
      </main>
    );
  return (
    <ProjectApp
      projectId={projects.snapshot.activeId}
      projectBusy={projects.busy}
      scope={scope}
      projectItems={projects.snapshot.items}
      onScopeChange={changeScope}
      onOpenConversation={(item) => {
        void (async () => {
          if (item.projectId !== projects.snapshot?.activeId)
            await projects.perform(async () => {
              const result = await window.modera.projects.select(
                item.projectId,
              );
              if (!result.ok) throw Error(result.error.message);
            });
          setNavigation({
            projectId: item.projectId,
            target: { type: "conversation", sessionId: item.id },
            key: Date.now(),
          });
          if (scope !== "recent") setScope(item.projectId);
        })();
      }}
      navigation={navigation}
      projectSelector={
        <ComposerProjectPicker
          onProjectAdded={setScope}
          snapshot={projects.snapshot}
          busy={projects.busy}
          perform={projects.perform}
          onSelectProject={changeScope}
        />
      }
      picker={
        <ProjectPicker
          onProjectAdded={setScope}
          snapshot={projects.snapshot}
          selectedProject={
            scope === "recent" || scope === "independent" ? undefined : scope
          }
          onSelectProject={changeScope}
          busy={projects.busy}
          error={projects.error}
          perform={projects.perform}
        />
      }
    />
  );
}
function ProjectApp({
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
  scope: string;
  projectItems: import("@modera/contracts").ProjectSnapshot["items"];
  onScopeChange: (value: string) => Promise<boolean>;
  onOpenConversation: (
    item: import("@modera/contracts").ConversationSummary,
  ) => void;
  projectId: string;
  projectBusy: boolean;
  picker: React.ReactNode;
  projectSelector: React.ReactNode;
  navigation?:
    | {
        projectId?: string;
        target: import("@modera/contracts").NotificationTarget;
        key: number;
      }
    | undefined;
}): React.JSX.Element {
  const listProjects = useMemo(
    () =>
      scope === "recent"
        ? [...projectItems.map((item) => item.id), "independent"]
        : [scope],
    [scope, projectItems],
  );
  const conversations = useConversations(projectId, listProjects);
  const api = useModelProfiles();
  const streams = useRunStreams(conversations.refresh);
  const [selection, setSelection] = useGlobalModel(api.enabledProfiles);
  const [settingsPage, setSettingsPage] = useState("");
  const { t, i18n } = useTranslation("core");
  const scopeProject = projectItems.find((item) => item.id === scope);
  const scopeLabel = scopeProject
    ? projectLabel(scopeProject, t)
    : t(
        scope === "independent"
          ? "project.independent"
          : "conversations.recentScope",
      );
  const [sourceTarget, setSourceTarget] = useState<{
    sessionId: string;
    messageId: string;
    key: number;
  }>();
  async function newDraft(): Promise<void> {
    if (projectBusy) return;
    const targetProject = scope === "recent" ? "independent" : scope;
    if (projectId !== targetProject && !(await onScopeChange(scope))) return;
    conversations.newDraft(targetProject);
  }
  useEffect(() => {
    conversations.setArchived(false);
  }, [scope]);
  useEffect(
    () =>
      window.modera.surfaces.onOpenSettings((value) => {
        setSettingsPage(value.page);
        setSettings(
          value.page.startsWith("plugin-details:")
            ? "plugins"
            : `plugin:${value.id}`,
        );
      }),
    [],
  );
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const [workbench, setWorkbench] = useState("home");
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
      void window.modera.plugins
        .workbenches(projectId, conversations.active?.id)
        .then((items) => {
          if (!alive || version !== generation) return;
          const available = items
            .filter(
              (item) =>
                item.slot === "workbench" &&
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
    const unsubscribe = window.modera.plugins.onUiChanged((event) => {
      if (!event.sessionId) refresh();
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [projectId, conversations.active?.id]);
  const activeWorkbench = workbenches.find((item) => item.id === workbench);
  const pluginsPage = workbench === "plugins" && settings === null;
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
      !["home", "plugins"].includes(target.workbench) &&
      !workbenches.some((item) => item.id === target.workbench)
    )
      return;
    crossProjectReplay.current = undefined;
    void (async () => {
      if (target.sessionId)
        await conversations.select(
          target.sessionId as import("@modera/contracts").SessionId,
        );
      else conversations.newDraft();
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
      new CustomEvent("modera:navigation-state", {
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
          const result = await window.modera.projects.select(target.projectId);
          if (!result.ok) throw Error(result.error.message);
          return;
        }
        if (target.sessionId) {
          const source = await conversationApi.get(
            target.sessionId as import("@modera/contracts").SessionId,
          );
          if (!source || source.deletedAt) throw Error("对话不可用");
          await conversations.select(source.id);
        } else conversations.newDraft();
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
    window.addEventListener("modera:navigate-back", back);
    window.addEventListener("modera:navigate-forward", forward);
    return () => {
      window.removeEventListener("modera:navigate-back", back);
      window.removeEventListener("modera:navigate-forward", forward);
    };
  }, [
    projectId,
    conversations.select,
    conversations.newDraft,
    onOpenConversation,
  ]);
  const consumedNavigation = useRef<number | undefined>(undefined);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  useEffect(() => {
    void window.modera.notifications.context({
      projectId,
      ...(settings === null &&
      !activeWorkbench &&
      !pluginsPage &&
      conversations.active?.id
        ? { sessionId: conversations.active.id }
        : {}),
    });
  }, [
    projectId,
    conversations.active?.id,
    settings,
    activeWorkbench,
    pluginsPage,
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
      setSettings(navigation.target.section);
      return;
    }
    const target = navigation.target;
    setWorkbench("home");
    setSettings(null);
    setSourceTarget(undefined);
    void conversations.select(
      target.sessionId as import("@modera/contracts").SessionId,
    );
    if (target.type === "panel")
      window.dispatchEvent(
        new CustomEvent("modera:notification-panel", { detail: target }),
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
    const openSettings = () => setSettings("general");
    window.addEventListener("modera:toggle-sidebar", toggleSidebar);
    window.addEventListener("modera:new-conversation", newConversation);
    window.addEventListener("modera:open-settings", openSettings);
    return () => {
      window.removeEventListener("modera:toggle-sidebar", toggleSidebar);
      window.removeEventListener("modera:new-conversation", newConversation);
      window.removeEventListener("modera:open-settings", openSettings);
    };
  }, [conversations.newDraft, scope, projectId, onScopeChange]);
  return (
    <div className="application-layout">
      <ActivityBar
        items={workbenches}
        active={settings ? "settings" : workbench}
        onHome={() => {
          setWorkbench("home");
          setSettings(null);
        }}
        onSettings={() => setSettings("general")}
        onPlugins={() => {
          setWorkbench("plugins");
          setSettings(null);
        }}
        onWorkbench={(id) => {
          setWorkbench(id);
          setSettings(null);
        }}
      />
      <ChatApp
        className={`shell${sidebarCollapsed ? " sidebar-collapsed" : ""}${activeWorkbench || settings || pluginsPage ? " workbench-mode" : ""}`}
        sidebar={
          <Sidebar
            recent={scope === "recent"}
            busy={projectBusy}
            newProjectLabel={
              scope === "recent" || scope === "independent"
                ? t("project.independent")
                : scopeLabel
            }
            onRecent={() => void onScopeChange("recent")}
            onCollapse={() => setSidebarCollapsed(true)}
            scopeLabel={scopeLabel}
            scopeDescription={
              scope === "recent"
                ? undefined
                : scope === "independent"
                  ? t("project.independentHint")
                  : t("conversations.projectScopeHint")
            }
            scopeKey={scope}
            resetKey={conversations.draftGeneration}
            projectLabels={
              scope === "recent"
                ? Object.fromEntries(
                    projectItems.map((item) => [
                      item.id,
                      projectLabel(item, t),
                    ]),
                  )
                : undefined
            }
            projects={picker}
            items={conversations.items}
            activeId={conversations.active?.id}
            settingsOpen={settings !== null}
            archived={conversations.archived}
            onArchiveView={conversations.setArchived}
            onUpdate={conversations.update}
            onDelete={conversations.remove}
            onNew={() => {
              setSourceTarget(undefined);
              newDraft();
              setSettings(null);
            }}
            onSearch={() =>
              window.dispatchEvent(new Event("modera:open-command-palette"))
            }
            onSelect={(id) => {
              setSourceTarget(undefined);
              const item = conversations.items.find((item) => item.id === id);
              if (item && item.projectId !== projectId)
                onOpenConversation(item);
              else void conversations.select(id);
              setSettings(null);
            }}
            onSettings={() => setSettings("general")}
          />
        }
      >
        <HostInjections projectId={projectId} />
        <div className="content-slot">
          <PluginUiProvider
            projectId={projectId}
            sessionId={conversations.active?.id ?? ""}
            openConversation={async (id, messageId) => {
              const source = await conversationApi
                .get(id as import("@modera/contracts").SessionId)
                .catch(() => null);
              if (!source || source.projectId !== projectId || source.deletedAt)
                return false;
              if (source.delegationSource) {
                window.dispatchEvent(
                  new CustomEvent("modera:open-child", {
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
            <PanelProvider ensureSession={conversations.ensureSession}>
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
                      setWorkbench("plugins");
                      setSettings(null);
                    },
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
                  pluginsPage ||
                  settings !== null
                }
              >
                <PanelDock>
                  <div className="workbench-chat">
                    <ChatWorkspace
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
                            !!streams[item.id]?.runId,
                        )
                      }
                      onOpenConversation={async (id) => {
                        await conversations.select(id);
                      }}
                      onOpenScheduledTask={(source) => {
                        void (async () => {
                          const available =
                            await window.modera.plugins.workbenches(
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
                      projectSelector={projectSelector}
                      sourceTarget={sourceTarget}
                      streams={streams}
                      conversation={
                        conversations.active?.projectId === projectId
                          ? conversations.active
                          : null
                      }
                      draftGeneration={conversations.draftGeneration}
                      profiles={api.enabledProfiles}
                      selection={selection}
                      onSelection={setSelection}
                      onSend={conversations.send}
                      onOpenSettings={() => setSettings("models")}
                    />
                  </div>
                </PanelDock>
              </div>
              {pluginsPage && (
                <main
                  className="plugins-workbench"
                  aria-label={t("plugins.title")}
                >
                  <PluginSettingsPage key={projectId} projectId={projectId} />
                </main>
              )}
              {settings !== null && (
                <SettingsPage
                  initialPage={settingsPage}
                  projectId={projectId}
                  section={settings}
                  onSectionChange={(section) => {
                    setSettingsPage("");
                    setSettings(section);
                  }}
                  onBack={() => setSettings(null)}
                  profiles={api.profiles}
                  onProfilesChanged={api.refresh}
                />
              )}
              {activeWorkbench &&
                activeWorkbench.conversationView?.placement !== "workbench" &&
                settings === null && (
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
            </PanelProvider>
          </PluginUiProvider>
          {(api.error || conversations.error) && (
            <p role="alert" className="app-error">
              {api.error || conversations.error}
            </p>
          )}
        </div>
      </ChatApp>
    </div>
  );
}
