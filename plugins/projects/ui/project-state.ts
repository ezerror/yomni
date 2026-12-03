import { useEffect } from "react";
import type { ProjectSnapshot } from "@yomni/contracts";
import { useProjects } from "./features/projects/useProjects";
import {
  OPERATION_ERROR_EVENT,
  type OperationFailure,
} from "./features/errors/operation-error-events";

export interface ProjectUiState {
  readonly snapshot: ProjectSnapshot | null;
  readonly busy: boolean;
  readonly error: string;
}

/** The workspace can resolve its draft scope without loading the project pickers. */
export function ProjectState({ onSnapshot, onError }: {
  readonly onSnapshot?: (state: ProjectUiState) => void;
  readonly onError?: (cause: unknown, projectId?: string) => void;
}) {
  const state = useProjects({ resolveInitialScope: true });
  useEffect(() => {
    const listener = (event: Event) => {
      const failure = (event as CustomEvent<OperationFailure>).detail;
      onError?.(failure.cause, failure.projectId);
    };
    window.addEventListener(OPERATION_ERROR_EVENT, listener);
    return () => window.removeEventListener(OPERATION_ERROR_EVENT, listener);
  }, [onError]);
  useEffect(() => {
    onSnapshot?.({ snapshot: state.snapshot, busy: state.busy, error: state.error });
  }, [onSnapshot, state.snapshot, state.busy, state.error]);
  return null;
}
