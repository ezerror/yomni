export const OPERATION_ERROR_EVENT = "yomni.operation-error";
export interface OperationFailure {
  cause: unknown;
  projectId?: string | undefined;
}
export function reportOperationError(cause: unknown, projectId?: string): void {
  console.warn("Yomni operation failed", cause);
  window.dispatchEvent(
    new CustomEvent<OperationFailure>(OPERATION_ERROR_EVENT, {
      detail: { cause, projectId },
    }),
  );
}
