/** Requests are scoped to the currently mounted native composer. */
type Handler = () => Promise<void>;
const handlers = new Map<string, Handler>();
const key = (projectId: string, sessionId: string) =>
  JSON.stringify([projectId, sessionId]);
export function registerComposerSubmit(
  projectId: string,
  sessionId: string,
  handler: Handler,
): () => void {
  const id = key(projectId, sessionId);
  handlers.set(id, handler);
  return () => {
    if (handlers.get(id) === handler) handlers.delete(id);
  };
}
export function requestComposerSubmit(
  projectId: string,
  sessionId: string,
): Promise<void> {
  const handler = handlers.get(key(projectId, sessionId));
  return handler
    ? handler()
    : Promise.reject(new Error("Composer unavailable"));
}
