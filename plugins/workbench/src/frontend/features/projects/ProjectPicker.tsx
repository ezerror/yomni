import {
  importProjectDirectory,
  createProjectDirectory,
} from "../../app/project-actions";
import { workbenchServices } from "../../services";
import { SidebarSection } from "../../app/SidebarSection";
import {
  createProjectSection,
  orderedProjects,
  updateOrganization,
  useSidebarOrganization,
} from "../../app/sidebar-organization";
import { ProjectDragRow } from "./ProjectDragRow";
import { SectionNameDialog } from "./SectionNameDialog";
import { useBackgroundTasks } from "../conversations/BackgroundTasks";
import { conversationStatusIds } from "../conversations/conversation-status";
import { SshConnectionsDialog } from "./SshConnectionsDialog";
import { useConversationActivity } from "../conversations/useConversationActivity";
import { useConversationUnread } from "../conversations/conversation-read-state";
import { SidebarReveal } from "@anypal/ui/animated-sidebar";
import { useSidebarLayout } from "../../app/sidebar-preferences";
import { useEffect, useRef, useState } from "react";
import {
  Plus,
  FolderPlus,
  FolderOpen,
  PanelLeft,
  List,
  ArrowDownUp,
  Pencil,
  X,
} from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import type { ProjectSnapshot } from "@anypal/contracts";
import { AnimatedSidebarGroup } from "@anypal/ui/animated-sidebar";
import { Menu, MenuAction, MenuPanel } from "@anypal/ui/menu";
import { PopoverMorph } from "@anypal/ui/popover-morph";
import { ProjectRow } from "./ProjectRow";
import "./projects.css";

interface Props {
  conversations?: readonly import("@anypal/contracts/conversation-workflow").ConversationWorkflowSummary[];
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
    () => localStorage.getItem("pal.sidebar.project-sort") ?? "recent",
  );
  useEffect(() => {
    const sync = (event: Event) =>
      setSort((event as CustomEvent<string>).detail);
    window.addEventListener("pal.sidebar-project-sort", sync);
    return () => window.removeEventListener("pal.sidebar-project-sort", sync);
  }, []);
  const [sshOpen, setSshOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const organization = useSidebarOrganization();
  const [sectionDialog, setSectionDialog] = useState<
    { projects: string[] } | { id: string; name: string } | null
  >(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [management, setManagement] = useState<
    Record<string, { action: "archive" | "hidden" | "select"; key: number }>
  >({});
  useEffect(() => {
    if (selectedProject)
      setExpanded((value) => new Set([...value, selectedProject]));
  }, [selectedProject, revealKey]);
  const anchor = useRef<HTMLButtonElement>(null);
  const projectIds = snapshot.items.map((project) => project.id);
  const visibleProjects = orderedProjects(
    projectIds,
    organization.projectOrder,
  ).map((id) => snapshot.items.find((project) => project.id === id)!);
  const addProject = (action: () => Promise<void>) =>
    perform(async () => {
      await action();
      const next = await workbenchServices().projects.list();
      if (
        next.activeId !== snapshot.activeId ||
        next.items.length !== snapshot.items.length
      )
        onProjectAdded?.(next.activeId);
    });
  function moveToSection(project: string, section?: string): void {
    updateOrganization((state) => {
      const projectSections = { ...state.projectSections };
      if (section) projectSections[project] = section;
      else delete projectSections[project];
      return { ...state, projectSections };
    });
  }
  const renderProject = (project: ProjectSnapshot["items"][number]) => (
    <div key={project.id} className="project-tree" data-project-id={project.id}>
      <ProjectDragRow
        id={project.id}
        projectIds={projectIds}
        onGroup={(source, target) =>
          setSectionDialog({ projects: [target, source] })
        }
      >
        <ProjectRow
          unread={!expanded.has(project.id) && unreadProjects.has(project.id)}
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
          sectionItems={[
            {
              label: t("sidebarSections.moveTo"),
              children: [
                {
                  label: t("project.title"),
                  checked: !organization.projectSections[project.id],
                  onSelect: () => moveToSection(project.id),
                },
                ...organization.sections.map((section) => ({
                  label: section.name,
                  checked:
                    organization.projectSections[project.id] === section.id,
                  onSelect: () => moveToSection(project.id, section.id),
                })),
              ],
            },
          ]}
          project={project}
          active={
            project.id ===
            (onSelectProject ? selectedProject : snapshot.activeId)
          }
          expanded={renderConversations ? expanded.has(project.id) : undefined}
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
      </ProjectDragRow>
      {renderConversations && (
        <SidebarReveal
          open={layout === "projects" && expanded.has(project.id)}
          className="project-conversations"
        >
          {renderConversations(project.id, management[project.id])}
        </SidebarReveal>
      )}
    </div>
  );
  return (
    <>
      <SidebarSection id="projects" acceptsProjects>
        <AnimatedSidebarGroup
          className="project-picker"
          collapsible
          unread={visibleProjects.some(
            (project) =>
              !organization.projectSections[project.id] &&
              unreadProjects.has(project.id),
          )}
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
                            "pal.sidebar.project-layout",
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
                            "pal.sidebar.project-layout",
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
                            "pal.sidebar.project-sort",
                            "recent",
                          );
                          window.dispatchEvent(
                            new CustomEvent("pal.sidebar-project-sort", {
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
                            "pal.sidebar.project-sort",
                            "manual",
                          );
                          window.dispatchEvent(
                            new CustomEvent("pal.sidebar-project-sort", {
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
            {visibleProjects
              .filter((project) => !organization.projectSections[project.id])
              .map(renderProject)}
          </div>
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
                  void addProject(() => importProjectDirectory());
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
                  void addProject(() => createProjectDirectory(name.trim()));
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
      </SidebarSection>
      {organization.sections.map((section) => (
        <SidebarSection key={section.id} id={section.id} acceptsProjects>
          <AnimatedSidebarGroup
            className="project-picker"
            collapsible
            label={section.name}
            unread={visibleProjects.some(
              (project) =>
                organization.projectSections[project.id] === section.id &&
                unreadProjects.has(project.id),
            )}
            actions={
              <Menu
                label={t("sidebarSections.actions")}
                items={[
                  {
                    label: t("sidebarSections.rename"),
                    icon: Pencil,
                    onSelect: () => setSectionDialog(section),
                  },
                  {
                    label: t("sidebarSections.remove"),
                    icon: X,
                    onSelect: () =>
                      updateOrganization((state) => ({
                        ...state,
                        sections: state.sections.filter(
                          (entry) => entry.id !== section.id,
                        ),
                        sectionOrder: state.sectionOrder.filter(
                          (id) => id !== section.id,
                        ),
                        projectSections: Object.fromEntries(
                          Object.entries(state.projectSections).filter(
                            ([, id]) => id !== section.id,
                          ),
                        ),
                      })),
                  },
                ]}
              >
                <span />
              </Menu>
            }
          >
            <div className="project-list">
              {visibleProjects
                .filter(
                  (project) =>
                    organization.projectSections[project.id] === section.id,
                )
                .map(renderProject)}
            </div>
          </AnimatedSidebarGroup>
        </SidebarSection>
      ))}
      {sectionDialog && (
        <SectionNameDialog
          initialName={"name" in sectionDialog ? sectionDialog.name : ""}
          onClose={() => setSectionDialog(null)}
          onSave={(name) => {
            updateOrganization((state) =>
              "projects" in sectionDialog
                ? createProjectSection(
                    state,
                    "section-" + crypto.randomUUID(),
                    name,
                    sectionDialog.projects.filter((id) =>
                      projectIds.includes(id),
                    ),
                  )
                : {
                    ...state,
                    sections: state.sections.map((section) =>
                      section.id === sectionDialog.id
                        ? { ...section, name }
                        : section,
                    ),
                  },
            );
            setSectionDialog(null);
          }}
        />
      )}
    </>
  );
}
