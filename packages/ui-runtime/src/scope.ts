/** Empty UI scope is omitted at the public service boundary. */
export const domainProjectId = (projectId?: string | null) =>
  projectId || undefined;
export function domainUiRequest<T extends { readonly projectId?: string }>(
  request: T,
) {
  const { projectId, ...data } = request;
  return { ...data, ...(projectId ? { projectId } : {}) };
}
