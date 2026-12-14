import { Tooltip } from "@yomni/ui/tooltip";
import { IconButton } from "@yomni/ui/primitives";
import { SidebarSection } from "./app/SidebarSection";
import { type ReactNode, useState } from "react";
import type { ConversationWorkflowSummary } from "@yomni/contracts/conversation-workflow";
import { useProjects } from "./features/projects/useProjects";
import { ProjectPicker } from "./features/projects/ProjectPicker";
import { ComposerProjectPicker } from "./features/projects/ComposerProjectPicker";
import { projectApi } from "./app/project-api";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
export { ProjectState, type ProjectUiState } from "./project-state";

import { useProjectDialogText } from "./features/projects/project-dialog-text";
import { ProjectSettingsDialog } from "./features/projects/ProjectSettingsDialog";
import { ProjectCreateDialog } from "./features/projects/ProjectCreateDialog";
import { FolderPlus, Folder, Plus } from "@yomni/ui/icons";
interface ProjectUiProps {
  readonly onSelectProject?: (id: string) => void | Promise<boolean>;
  readonly onProjectAdded?: (id: string) => void;
  readonly onNew?: (id: string) => void;
  readonly selectedOnly?: boolean;
  readonly selectedProject?: string;
  readonly revealKey?: number;
  readonly conversations?: readonly ConversationWorkflowSummary[];
  readonly statusIds?: readonly string[];
  readonly variant?: "inline" | "composer" | "dialog" | "settings" | "rail";
  readonly onClose?: () => void;
  readonly layout?: string;
  readonly onLayout?: (value: string) => void;
  readonly conversationStyle?: "classic" | "cards";
  readonly onConversationStyle?: (style: "classic" | "cards") => void;
  readonly sections?: readonly { id: string; content: ReactNode }[];
  readonly before?: ReactNode;
  readonly after?: ReactNode;
  readonly renderConversations?: (
    id: string,
    request?: { action: "archive" | "hidden" | "select"; key: number },
  ) => ReactNode;
}

export function ProjectNavigation(props: ProjectUiProps) {
  const services = useApplicationServices();
  const state = useProjects();
  return (
    <>
      {props.sections?.map(({ id, content }) => (
        <SidebarSection key={id} id={`workspace:${id}`}>
          {content}
        </SidebarSection>
      ))}
      {props.before && (
        <SidebarSection id="pinned">{props.before}</SidebarSection>
      )}
      {state.snapshot && props.layout !== "merged" && (
        <ProjectPicker
          layout={props.layout ?? "projects"}
          onLayout={props.onLayout ?? (() => {})}
          conversationStyle={props.conversationStyle ?? "classic"}
          onConversationStyle={props.onConversationStyle}
          snapshot={state.snapshot}
          busy={state.busy}
          perform={state.perform}
          conversations={props.conversations}
          statusIds={new Set(props.statusIds)}
          revealKey={props.revealKey}
          selectedOnly={props.selectedOnly ?? false}
          selectedProject={props.selectedProject}
          onProjectAdded={props.onProjectAdded}
          renderConversations={props.renderConversations}
          onNew={props.onNew}
          onSelectProject={(id) => {
            void state.perform(async () => {
              await projectApi(services).select(id);
              await props.onSelectProject?.(id);
            });
          }}
        />
      )}
      {props.after && (
        <SidebarSection id="recent">{props.after}</SidebarSection>
      )}
    </>
  );
}

export function ProjectSelector(props: ProjectUiProps) {
  const services = useApplicationServices();
  const state = useProjects();
  const text = useProjectDialogText();
  const [dialog, show] = useState<"settings" | "add">();
  if (!state.snapshot) return null;
  if (props.variant === "rail") {
    return (
      <>
        <Tooltip content={text("title")} side="right">
          <IconButton type="button" variant="ghost" disabled={state.busy}
            aria-label={text("title")} aria-haspopup="dialog" aria-expanded={dialog === "add"}
            onClick={() => show("add")}>
            <Plus size={16} />
          </IconButton>
        </Tooltip>
        {dialog === "add" && (
          <ProjectCreateDialog close={() => show(undefined)} added={props.onProjectAdded} />
        )}
      </>
    );
  }
  if (props.variant === "settings") {
    const project = state.snapshot.items.find(
      (p) => p.id === (props.selectedProject ?? state.snapshot?.activeId),
    );
    const close = () => show(undefined);
    return (
      <div className="studio-projects">
        <button
          type="button"
          disabled={!project}
          onClick={() => show("settings")}
        >
          <Folder size={16} />
          {text("settings")}
          <span>{project?.name ?? "—"}</span>
        </button>
        <button type="button" disabled={state.busy} onClick={() => show("add")}>
          <FolderPlus size={16} />
          {text("title")}
          <Plus size={14} />
        </button>
        {project && dialog === "settings" && (
          <ProjectSettingsDialog
            key={project.id}
            project={project}
            close={close}
          />
        )}
        {dialog === "add" && (
          <ProjectCreateDialog close={close} added={props.onProjectAdded} />
        )}
      </div>
    );
  }
  return (
    <ComposerProjectPicker
      variant={props.variant}
      onClose={props.onClose}
      snapshot={{
        ...state.snapshot,
        activeId: props.selectedProject ?? state.snapshot.activeId,
      }}
      busy={state.busy}
      onProjectAdded={props.onProjectAdded}
      onSelectProject={(id) => {
        if (props.variant === "dialog" && props.onSelectProject) {
          void props.onSelectProject(id);
          return;
        }
        void state.perform(async () => {
          await projectApi(services).select(id);
          await props.onSelectProject?.(id);
        });
      }}
    />
  );
}
