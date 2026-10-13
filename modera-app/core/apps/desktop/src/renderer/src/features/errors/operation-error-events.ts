export const OPERATION_ERROR_EVENT = "modera:operation-error";
export const PROJECT_DIRECTORY_CHANGE_EVENT = "modera:project-directory-change";
export interface OperationFailure {
  cause: unknown;
  projectId?: string | undefined;
}
export function reportOperationError(cause: unknown, projectId?: string): void {
  console.warn("Modera operation failed", cause);
  window.dispatchEvent(
    new CustomEvent<OperationFailure>(OPERATION_ERROR_EVENT, {
      detail: { cause, projectId },
    }),
  );
}
