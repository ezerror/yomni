const listeners = new Set<(cause: unknown) => void>();
export function reportOperationError(cause: unknown): void {
  console.warn("Companion operation failed", cause);
  for (const listener of listeners) listener(cause);
}
export function onOperationError(
  listener: (cause: unknown) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
