import { SidebarSection } from "./app/SidebarSection";
import { useEffect, type ReactNode } from "react";
import type { ProjectSnapshot } from "@anypal/contracts";
import type { ConversationWorkflowSummary } from "@anypal/contracts/conversation-workflow";
import { useProjects } from "./features/projects/useProjects";
import { ProjectPicker } from "./features/projects/ProjectPicker";
import { ComposerProjectPicker } from "./features/projects/ComposerProjectPicker";
import { SshHostKeyRequests } from "./features/projects/SshHostKeyRequests";
import { projectApi } from "./app/project-api";
import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";
import {
  OPERATION_ERROR_EVENT,
  type OperationFailure,
} from "./features/errors/operation-error-events";

export interface ProjectUiState {
  readonly snapshot: ProjectSnapshot | null;
  readonly busy: boolean;
  readonly error: string;
}

interface ProjectUiProps {
  readonly onError?: (cause: unknown, projectId?: string) => void;
  readonly onSnapshot?: (state: ProjectUiState) => void;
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

/** A plain projection: the receiving workspace never receives Projects' service clients. */
export function ProjectState({ onSnapshot, onError }: ProjectUiProps) {
  const state = useProjects();
  useEffect(() => {
    const listener = (event: Event) => {
      const failure = (event as CustomEvent<OperationFailure>).detail;
      onError?.(failure.cause, failure.projectId);
    };
    window.addEventListener(OPERATION_ERROR_EVENT, listener);
    return () => window.removeEventListener(OPERATION_ERROR_EVENT, listener);
  }, [onError]);
  useEffect(() => {
    onSnapshot?.({
      snapshot: state.snapshot,
      busy: state.busy,
      error: state.error,
    });
  }, [onSnapshot, state.snapshot, state.busy, state.error]);
  return <SshHostKeyRequests />;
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
