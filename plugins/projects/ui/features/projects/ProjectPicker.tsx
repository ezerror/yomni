import { Tooltip } from "@yomni/ui/tooltip";
import { SidebarSection } from "../../app/SidebarSection";
import {
  createProjectSection,
  orderedProjects,
  updateOrganization,
  useSidebarOrganization,
} from "../../app/sidebar-organization";
import { ProjectDragRow } from "./ProjectDragRow";
import { SectionNameDialog } from "./SectionNameDialog";
import { ProjectCreateDialog } from "./ProjectCreateDialog";
import { IconButton } from "@yomni/ui/primitives";
import { SidebarReveal } from "@yomni/ui/animated-sidebar";
import { useEffect, useState } from "react";
import {
  Plus,
  FolderOpen,
  PanelLeft,
  List,
  ArrowDownUp,
  Pencil,
  X,
} from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import type { ProjectSnapshot } from "@yomni/contracts";
import { AnimatedSidebarGroup } from "@yomni/ui/animated-sidebar";
import { Menu } from "@yomni/ui/menu";
import { ProjectRow } from "./ProjectRow";
import "./projects.css";

interface Props {
  selectedOnly?: boolean;
  layout: string;
  onLayout: (value: string) => void;
  conversationStyle: "classic" | "cards";
  onConversationStyle?: ((style: "classic" | "cards") => void) | undefined;
  statusIds?: ReadonlySet<string>;
  conversations?: readonly import("@yomni/contracts/conversation-workflow").ConversationWorkflowSummary[];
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
  layout,
  onLayout: setLayout,
  conversationStyle,
  onConversationStyle,
  conversations = [],
  statusIds = new Set(),
  revealKey,
  renderConversations,
  onNew,
  selectedOnly,
  selectedProject,
  onSelectProject,
  snapshot,
  busy,
  perform,
  onProjectAdded,
}: Props): React.JSX.Element {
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
  const [sort, setSort] = useState(
    () => localStorage.getItem("yomni.sidebar.project-sort") ?? "recent",
  );
  useEffect(() => {
    const sync = (event: Event) =>
      setSort((event as CustomEvent<string>).detail);
    window.addEventListener("yomni.sidebar-project-sort", sync);
    return () => window.removeEventListener("yomni.sidebar-project-sort", sync);
  }, []);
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
  const projectIds = snapshot.items.map((project) => project.id);
  const visibleProjects = orderedProjects(
    projectIds,
    organization.projectOrder,
  ).map((id) => snapshot.items.find((project) => project.id === id)!);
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
  if (selectedOnly) {
    const current = visibleProjects.find((project) => project.id === selectedProject);
    return current ? (
      <SidebarSection id="projects">
        <div className="project-picker">
          <div className="project-list" id="sidebar-projects">{renderProject(current)}</div>
        </div>
      </SidebarSection>
    ) : <></>;
  }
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
                            "yomni.sidebar.project-layout",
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
                            "yomni.sidebar.project-layout",
                            "merged",
                          );
                        },
                      },
                    ],
                  },
                  ...(onConversationStyle ? [{
                    label: t("navigation.conversationStyle"),
                    icon: List,
                    children: (["classic", "cards"] as const).map((style) => ({
                      label: t(`navigation.conversationStyle.${style}`),
                      checked: conversationStyle === style,
                      onSelect: () => onConversationStyle(style),
                    })),
                  }] : []),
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
                            "yomni.sidebar.project-sort",
                            "recent",
                          );
                          window.dispatchEvent(
                            new CustomEvent("yomni.sidebar-project-sort", {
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
                            "yomni.sidebar.project-sort",
                            "manual",
                          );
                          window.dispatchEvent(
                            new CustomEvent("yomni.sidebar-project-sort", {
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
              <Tooltip content={t("project.add")}>
                <IconButton
                  variant="ghost"
                  size="icon"
                  className="yomni-chat-toolbar-button"
                  disabled={busy}
                  aria-label={t("project.add")}
                  aria-haspopup="dialog"
                  aria-expanded={adding}
                  onClick={() => setAdding(!adding)}
                >
                  <Plus size={16} />
                </IconButton>
              </Tooltip>
            </>
          }
        >
          <div className="project-list" id="sidebar-projects">
            {visibleProjects
              .filter((project) => !organization.projectSections[project.id])
              .map(renderProject)}
          </div>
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
      {adding && (
        <ProjectCreateDialog
          close={() => setAdding(false)}
          added={onProjectAdded}
        />
      )}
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
