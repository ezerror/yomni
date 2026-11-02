/** Business preference scope; never activates a plugin or grants access to its data. */
export interface PreferenceScope {
  readonly projectId?: string;
  readonly sessionId?: string;
}
export type PreferenceScopeSource = "global" | "project" | "overlay";
export function preferenceScopeKey(scope: PreferenceScope): string {
  return JSON.stringify([scope.projectId || null, scope.sessionId || null]);
}
/** Most specific first. Projectless sessions have their own overlay above global defaults. */
export function preferenceScopeLayers(
  scope: PreferenceScope,
): readonly { readonly key: string; readonly source: PreferenceScopeSource }[] {
  const layers = [
    {
      key: preferenceScopeKey(scope),
      source: scope.sessionId
        ? ("overlay" as const)
        : scope.projectId
          ? ("project" as const)
          : ("global" as const),
    },
    {
      key: preferenceScopeKey(
        scope.projectId ? { projectId: scope.projectId } : {},
      ),
      source: scope.projectId ? ("project" as const) : ("global" as const),
    },
    { key: preferenceScopeKey({}), source: "global" as const },
  ];
  return layers.filter(
    (layer, index) =>
      layers.findIndex((candidate) => candidate.key === layer.key) === index,
  );
}
