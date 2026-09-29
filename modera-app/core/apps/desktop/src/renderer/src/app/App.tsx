import { ChatApp } from "@modera/ui";
import { useRunStreams } from "../features/chat/useRunStreams";
import { useGlobalModel } from "./useGlobalModel";
import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { PanelProvider } from "../features/panels/PanelProvider";
import { PanelDock } from "../features/panels/PanelDock";
import { PluginUiProvider } from "../features/plugin-ui/PluginUiProvider";
import { useProjects } from "../features/projects/useProjects";
import { ProjectPicker } from "../features/projects/ProjectPicker";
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
  if (!projects.snapshot)
    return (
      <main className="shell">
        <p role="status">{projects.error || "Modera…"}</p>
      </main>
    );
  return (
    <ProjectApp
      projectId={projects.snapshot.activeId}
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
}: {
  projectId: string;
  picker: React.ReactNode;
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
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  useEffect(() => {
    const toggleSidebar = () => setSidebarCollapsed((value) => !value);
    const newConversation = () => {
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
    <ChatApp
      className={`shell${sidebarCollapsed ? " sidebar-collapsed" : ""}`}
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
            return true;
          }}
        >
          <PanelProvider ensureSession={conversations.ensureSession}>
            <PanelDock>
              {settings === null ? (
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
              ) : (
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
            </PanelDock>
          </PanelProvider>
        </PluginUiProvider>
        {(api.error || conversations.error) && (
          <p role="alert" className="app-error">
            {api.error || conversations.error}
          </p>
        )}
      </div>
    </ChatApp>
  );
}
