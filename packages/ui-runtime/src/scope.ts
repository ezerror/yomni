/** Empty UI scope is omitted at the public service boundary. */
export type ProjectScopeResolver = (
  projectId?: string | null,
) => string | undefined;
export const domainProjectId = (projectId?: string | null) =>
  projectId || undefined;
export function domainUiRequest<T extends { readonly projectId?: string }>(
  request: T,
  resolveProjectId: ProjectScopeResolver = domainProjectId,
) {
  const { projectId: scope, ...data } = request;
  const projectId = resolveProjectId(scope);
  return { ...data, ...(projectId ? { projectId } : {}) };
}
