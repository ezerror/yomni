import { ChatApp } from "@modera/ui";
import { ActivityBar } from "./ActivityBar";
import { PluginWorkbench } from "../features/plugin-ui/PluginWorkbench";
import type { PluginUiDescriptor } from "@modera/contracts";
import "./workbench.css";
import { useRunStreams } from "../features/chat/useRunStreams";
import { useGlobalModel } from "./useGlobalModel";
import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { PanelProvider } from "../features/panels/PanelProvider";
import { PanelDock } from "../features/panels/PanelDock";
import { PluginUiProvider } from "../features/plugin-ui/PluginUiProvider";
import { useProjects } from "../features/projects/useProjects";
import { ProjectPicker } from "../features/projects/ProjectPicker";
import { ComposerProjectPicker } from "../features/projects/ComposerProjectPicker";
import { Sidebar } from "./Sidebar";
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
  const [navigation, setNavigation] = useState<{ projectId?: string; target: import("@modera/contracts").NotificationTarget; key: number }>();
  useEffect(() => window.modera.notifications.onNavigate(value => {
    void (async () => {
      if (value.projectId && value.projectId !== projects.snapshot?.activeId)
        await projects.perform(async () => { const result = await window.modera.projects.select(value.projectId!); if (!result.ok) throw Error(result.error.message); });
      setNavigation({ ...value, key: Date.now() });
    })();
  }), [projects.snapshot?.activeId]);
  if (!projects.snapshot)
    return (
      <main className="shell">
        <p role="status">{projects.error || "Modera…"}</p>
      </main>
    );
  return (
    <ProjectApp
      projectId={projects.snapshot.activeId}
      navigation={navigation}
      projectSelector={<ComposerProjectPicker snapshot={projects.snapshot} busy={projects.busy} perform={projects.perform} />}
      picker={
        <ProjectPicker
          snapshot={projects.snapshot}
          busy={projects.busy}
          error={projects.error}
          perform={projects.perform}
        />
      }
    />
  );
}
function ProjectApp({
  projectId,
  picker,
  projectSelector,
  navigation,
}: {
  projectId: string;
  picker: React.ReactNode;
  projectSelector: React.ReactNode;
  navigation?: { projectId?: string; target: import("@modera/contracts").NotificationTarget; key: number } | undefined;
}): React.JSX.Element {
  const conversations = useConversations(projectId);
  const api = useModelProfiles();
  const streams = useRunStreams(conversations.refresh);
  const [selection, setSelection] = useGlobalModel(api.enabledProfiles);
  const [settingsPage, setSettingsPage] = useState("");
  const { t } = useTranslation("core");
  const [sourceTarget, setSourceTarget] = useState<{
    sessionId: string;
    messageId: string;
    key: number;
  }>();
  useEffect(
    () =>
      window.modera.surfaces.onOpenSettings((value) => {
        setSettingsPage(value.page);
        setSettings(`plugin:${value.id}`);
      }),
    [],
  );
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const [workbench, setWorkbench] = useState("home");
  const [workbenches, setWorkbenches] = useState<readonly PluginUiDescriptor[]>([]);
  useEffect(() => {
    let alive = true, generation = 0;
    const refresh = () => { const version = ++generation; void window.modera.plugins.uiList(projectId).then(items => {
      if (!alive || version !== generation) return;
      const available = items.filter(item => item.slot === "workbench").sort((a, b) => (a.workbench?.order ?? 0) - (b.workbench?.order ?? 0) || a.id.localeCompare(b.id));
      setWorkbenches(available);
      setWorkbench(current => current === "home" || available.some(item => item.id === current) ? current : "home");
    }).catch(() => { if (alive && version === generation) { setWorkbenches([]); setWorkbench("home"); } }); };
    setWorkbench("home"); setWorkbenches([]); refresh();
    const unsubscribe = window.modera.plugins.onUiChanged(event => { if (!event.sessionId) refresh(); });
    return () => { alive = false; unsubscribe(); };
  }, [projectId]);
  const activeWorkbench = workbenches.find(item => item.id === workbench);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  useEffect(() => {
    void window.modera.notifications.context({ projectId, ...(settings === null && !activeWorkbench && conversations.active?.id ? { sessionId: conversations.active.id } : {}) });
  }, [projectId, conversations.active?.id, settings, activeWorkbench]);
  useEffect(() => {
    if (!navigation || (navigation.projectId && navigation.projectId !== projectId)) return;
    if (navigation.target.type === "settings") { setSettings(navigation.target.section); return; }
    const target = navigation.target;
    setWorkbench("home");
    setSettings(null); setSourceTarget(undefined);
    void conversations.select(target.sessionId as import("@modera/contracts").SessionId);
    if (target.type === "panel") window.dispatchEvent(new CustomEvent("modera:notification-panel", { detail: target }));
  }, [navigation, projectId]);
  useEffect(() => {
    const toggleSidebar = () => setSidebarCollapsed((value) => !value);
    const newConversation = () => {
      setWorkbench("home");
      setSourceTarget(undefined);
      conversations.newDraft();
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
  }, [conversations.newDraft]);
  return (
    <div className="application-layout">
    <ActivityBar items={workbenches} active={settings ? "settings" : workbench} onHome={() => { setWorkbench("home"); setSettings(null); }} onSettings={() => setSettings("general")} onWorkbench={id => { setWorkbench(id); setSettings(null); }} />
    <ChatApp
      className={`shell${sidebarCollapsed ? " sidebar-collapsed" : ""}${activeWorkbench || settings ? " workbench-mode" : ""}`}
      sidebar={
        <Sidebar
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
            conversations.newDraft();
            setSettings(null);
          }}
          onSelect={(id) => {
            setSourceTarget(undefined);
            void conversations.select(id);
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
            <div className="workbench-home" hidden={!!activeWorkbench || settings !== null}>
            <PanelDock>
              <div className="workbench-chat">
                <ChatWorkspace
                  onRefresh={conversations.refresh}
                  onBranch={(id, content) =>
                    conversations.fork(id, content, selection)
                  }
                  onOpenBranchSource={async (origin) => {
                    const source = await conversationApi.get(origin.sessionId);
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
                  onPlugins={() => {
                    setSettingsPage("");
                    setSettings("plugins");
                  }}
                  onNewConversation={conversations.newDraft}
                  projectId={projectId}
                  projectSelector={projectSelector}
                  sourceTarget={sourceTarget}
                  streams={streams}
                  conversation={conversations.active}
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
            {activeWorkbench && settings === null && <PluginWorkbench key={`${projectId}:${activeWorkbench.id}`} descriptor={activeWorkbench} projectId={projectId} />}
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
