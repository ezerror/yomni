import { SidebarSection } from "./app/SidebarSection";
import type { ReactNode } from "react";
import type { ConversationWorkflowSummary } from "@yomni/contracts/conversation-workflow";
import { useProjects } from "./features/projects/useProjects";
import { ProjectPicker } from "./features/projects/ProjectPicker";
import { ComposerProjectPicker } from "./features/projects/ComposerProjectPicker";
import { projectApi } from "./app/project-api";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
export { ProjectState, type ProjectUiState } from "./project-state";

interface ProjectUiProps {
  readonly onSelectProject?: (id: string) => void | Promise<boolean>;
  readonly onProjectAdded?: (id: string) => void;
  readonly onNew?: (id: string) => void;
  readonly selectedProject?: string;
  readonly revealKey?: number;
  readonly conversations?: readonly ConversationWorkflowSummary[];
  readonly statusIds?: readonly string[];
  readonly variant?: "inline" | "composer";
  readonly layout?: string;
  readonly onLayout?: (value: string) => void;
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
      {props.before && (
        <SidebarSection id="pinned">{props.before}</SidebarSection>
      )}
      {state.snapshot && props.layout !== "merged" && (
        <ProjectPicker
          layout={props.layout ?? "projects"}
          onLayout={props.onLayout ?? (() => {})}
          snapshot={state.snapshot}
          busy={state.busy}
          perform={state.perform}
          conversations={props.conversations}
          statusIds={new Set(props.statusIds)}
          revealKey={props.revealKey}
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
  if (!state.snapshot) return null;
  return (
    <ComposerProjectPicker
      variant={props.variant}
      snapshot={{
        ...state.snapshot,
        activeId: props.selectedProject ?? state.snapshot.activeId,
      }}
      busy={state.busy}
      perform={state.perform}
      onProjectAdded={props.onProjectAdded}
      onSelectProject={(id) => {
        void state.perform(async () => {
          await projectApi(services).select(id);
          await props.onSelectProject?.(id);
        });
      }}
    />
  );
}
