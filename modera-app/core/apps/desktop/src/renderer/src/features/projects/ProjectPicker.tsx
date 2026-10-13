import { useBackgroundTasks } from "../conversations/BackgroundTasks";
import { conversationStatusIds } from "../conversations/conversation-status";
import { SshConnectionsDialog } from "./SshConnectionsDialog";
import { useConversationActivity } from "../conversations/useConversationActivity";
import { useConversationUnread } from "../conversations/conversation-read-state";
import { SidebarReveal } from "@modera/ui";
import { useSidebarLayout } from "../../app/sidebar-preferences";
import { useEffect, useRef, useState } from "react";
import {
  Plus,
  FolderPlus,
  FolderOpen,
  PanelLeft,
  List,
  ArrowDownUp,
} from "@modera/ui/icons";
import { useTranslation } from "react-i18next";
import type { ProjectSnapshot } from "@modera/contracts";
import {
  AnimatedSidebarGroup,
  Menu,
  MenuAction,
  MenuPanel,
  PopoverMorph,
} from "@modera/ui";
import { ProjectRow } from "./ProjectRow";
import "./projects.css";

interface Props {
  conversations?: readonly import("@modera/contracts").ConversationSummary[];
  revealKey?: number | undefined;
  renderConversations?:
    | ((
        id: string,
        request?: { action: "archive" | "hidden" | "select"; key: number },
      ) => React.ReactNode)
    | undefined;
  onNew?: ((id: string) => void) | undefined;
  selectedProject?: string | undefined;
  onSelectProject?: ((id: string) => void) | undefined;
  snapshot: ProjectSnapshot;
  busy: boolean;
  perform(action: () => Promise<void>, projectId?: string): Promise<void>;
  onProjectAdded?: ((id: string) => void) | undefined;
}
export function ProjectPicker({
  conversations = [],
  revealKey,
  renderConversations,
  onNew,
  selectedProject,
  onSelectProject,
  snapshot,
  busy,
  perform,
  onProjectAdded,
}: Props): React.JSX.Element {
  const unread = useConversationUnread();
  const activity = useConversationActivity();
  const background = useBackgroundTasks();
  const statusIds = conversationStatusIds(
    unread,
    activity,
    background.tasks,
    background.failures,
  );
  const unreadProjects = new Set(
    conversations
      .filter(
        (item) =>
          statusIds.has(item.id) &&
          !item.archived &&
          !item.hidden &&
          !item.deletedAt,
      )
      .map((item) => item.projectId),
  );
  const { t } = useTranslation("core");
  const [layout, setLayout] = useSidebarLayout();
  const [sort, setSort] = useState(
    () => localStorage.getItem("modera.sidebar.project-sort") ?? "recent",
  );
  useEffect(() => {
    const sync = (event: Event) =>
      setSort((event as CustomEvent<string>).detail);
    window.addEventListener("modera:sidebar-project-sort", sync);
    return () =>
      window.removeEventListener("modera:sidebar-project-sort", sync);
  }, []);
  const [sshOpen, setSshOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [management, setManagement] = useState<
    Record<string, { action: "archive" | "hidden" | "select"; key: number }>
  >({});
  useEffect(() => {
    if (selectedProject)
      setExpanded((value) => new Set([...value, selectedProject]));
  }, [selectedProject, revealKey]);
  const anchor = useRef<HTMLButtonElement>(null);
  const preview = snapshot.items.slice(0, 3);
  const selected = snapshot.items.find((item) => item.id === selectedProject);
  if (selected && !preview.some((item) => item.id === selected.id))
    preview.splice(2, 1, selected);
  const visibleProjects = showAll ? snapshot.items : preview;
  const addProject = (action: () => Promise<void>) =>
    perform(async () => {
      await action();
      const next = await window.modera.projects.list();
      if (
        next.activeId !== snapshot.activeId ||
        next.items.length !== snapshot.items.length
      )
        onProjectAdded?.(next.activeId);
    });
  return (
    <>
      <AnimatedSidebarGroup
        className="project-picker"
        collapsible
        unread={unreadProjects.size > 0}
        label={t("project.title")}
        actions={
          <>
            <Menu
              className="project-group-menu"
              label={t("project.actions")}
              items={[
                {
                  label: t("navigation.organizeSidebar"),
                  icon: PanelLeft,
                  children: [
                    {
                      label: t("navigation.byProject"),
                      icon: FolderOpen,
                      checked: layout === "projects",
                      onSelect: () => {
                        setLayout("projects");
                        localStorage.setItem(
                          "modera.sidebar.project-layout",
                          "projects",
                        );
                      },
                    },
                    {
                      label: t("navigation.merged"),
                      icon: List,
                      checked: layout === "merged",
                      onSelect: () => {
                        setLayout("merged");
                        localStorage.setItem(
                          "modera.sidebar.project-layout",
                          "merged",
                        );
                      },
                    },
                  ],
                },
                {
                  label: t("navigation.chatSort"),
                  icon: ArrowDownUp,
                  children: [
                    {
                      label: t("navigation.recentSort"),
                      checked: sort === "recent",
                      onSelect: () => {
                        setSort("recent");
                        localStorage.setItem(
                          "modera.sidebar.project-sort",
                          "recent",
                        );
                        window.dispatchEvent(
                          new CustomEvent("modera:sidebar-project-sort", {
                            detail: "recent",
                          }),
                        );
                      },
                    },
                    {
                      label: t("navigation.manualSort"),
                      checked: sort === "manual",
                      onSelect: () => {
                        setSort("manual");
                        localStorage.setItem(
                          "modera.sidebar.project-sort",
                          "manual",
                        );
                        window.dispatchEvent(
                          new CustomEvent("modera:sidebar-project-sort", {
                            detail: "manual",
                          }),
                        );
                      },
                    },
                  ],
                },
              ]}
            >
              <span />
            </Menu>
            <button
              type="button"
              className="mu-chat-toolbar-button"
              disabled={busy}
              ref={anchor}
              aria-label={t("project.add")}
              aria-haspopup="menu"
              aria-expanded={adding}
              title={t("project.add")}
              onClick={() => setAdding(!adding)}
            >
              <Plus size={16} />
            </button>
          </>
        }
      >
        <div className="project-list" id="sidebar-projects">
          {visibleProjects.map((project) => (
            <div
              key={project.id}
              className="project-tree"
              data-project-id={project.id}
            >
              <ProjectRow
                unread={
                  !expanded.has(project.id) && unreadProjects.has(project.id)
                }
                onManage={
                  renderConversations
                    ? (action) => {
                        setExpanded((value) => new Set([...value, project.id]));
                        setManagement((value) => ({
                          ...value,
                          [project.id]: { action, key: Date.now() },
                        }));
                      }
                    : undefined
                }
                project={project}
                active={
                  project.id ===
                  (onSelectProject ? selectedProject : snapshot.activeId)
                }
                expanded={
                  renderConversations ? expanded.has(project.id) : undefined
                }
                onNew={
                  onNew
                    ? (id) => {
                        setExpanded((value) => new Set([...value, id]));
                        onNew(id);
                      }
                    : undefined
                }
                onSelect={
                  renderConversations
                    ? (id) =>
                        setExpanded((value) => {
                          const next = new Set(value);
                          if (next.has(id)) next.delete(id);
                          else next.add(id);
                          return next;
                        })
                    : onSelectProject
                }
                busy={busy}
                perform={perform}
              />
              {renderConversations && (
                <SidebarReveal
                  open={layout === "projects" && expanded.has(project.id)}
                  className="project-conversations"
                >
                  {renderConversations(project.id, management[project.id])}
                </SidebarReveal>
              )}
            </div>
          ))}
        </div>
        {snapshot.items.length > 3 && (
          <button
            className="project-list-more"
            type="button"
            aria-expanded={showAll}
            aria-controls="sidebar-projects"
            onClick={() => setShowAll(!showAll)}
          >
            {t(showAll ? "project.showLess" : "project.showAll")}
          </button>
        )}
        <PopoverMorph
          open={adding}
          onOpenChange={setAdding}
          anchor={anchor.current}
        >
          <MenuPanel label={t("project.add")}>
            <MenuAction
              icon={<FolderPlus size={16} />}
              disabled={busy}
              onSelect={() => {
                setAdding(false);
                setCreating(true);
                setName("");
              }}
            >
              {t("project.create")}
            </MenuAction>
            <MenuAction
              icon={<FolderOpen size={16} />}
              disabled={busy}
              onSelect={() => {
                setAdding(false);
                void addProject(() => window.modera.projects.importDirectory());
              }}
            >
              {t("project.import")}
            </MenuAction>
            <MenuAction
              icon={<FolderOpen size={16} />}
              disabled={busy}
              onSelect={() => {
                setAdding(false);
                setSshOpen(true);
              }}
            >
              {t("ssh.title")}
            </MenuAction>
          </MenuPanel>
        </PopoverMorph>
        {sshOpen && (
          <SshConnectionsDialog
            close={() => setSshOpen(false)}
            added={() => addProject(async () => {})}
          />
        )}
        {creating && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim()) {
                void addProject(() =>
                  window.modera.projects.createDirectory(name.trim()),
                );
                setCreating(false);
              }
            }}
          >
            <input
              autoFocus
              maxLength={80}
              value={name}
              aria-label={t("project.name")}
              placeholder={t("project.name")}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setCreating(false);
              }}
            />
            <button disabled={!name.trim() || busy}>
              {t("project.confirm")}
            </button>
          </form>
        )}
      </AnimatedSidebarGroup>
    </>
  );
}
