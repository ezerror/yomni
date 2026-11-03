/** Local view names never become domain project identifiers. */
export function domainProjectId(scope?: string | null): string | undefined {
  return scope && scope !== "recent" && scope !== "independent"
    ? scope
    : undefined;
}

/** Translate local navigation scope only at the public request boundary. */
export function domainUiRequest<T extends { readonly projectId?: string }>(
  request: T,
): Omit<T, "projectId"> & { readonly projectId?: string } {
  const { projectId: localScope, ...value } = request;
  const projectId = domainProjectId(localScope);
  return { ...value, ...(projectId ? { projectId } : {}) };
}
