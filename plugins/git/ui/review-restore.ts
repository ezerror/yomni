type Selection = {
  scope?: { kind: string; ref?: string } | undefined;
  runId?: string | undefined;
};

export function matchesReviewCheckpoint(
  current: Selection & { selected?: { path: string } | undefined; gitError?: boolean; error?: string },
  saved: Selection & { path?: string | undefined },
): boolean {
  return !current.error && !current.gitError && !!current.scope && !!saved.scope &&
    current.scope.kind === saved.scope.kind &&
    current.scope.ref === saved.scope.ref &&
    (current.runId ?? "") === (saved.runId ?? "") &&
    current.selected?.path === saved.path;
}
