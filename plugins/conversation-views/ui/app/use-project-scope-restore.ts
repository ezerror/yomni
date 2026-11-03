import { useEffect, useRef } from "react";
import type { ProjectSnapshot } from "@anypal/contracts";

/** A pending view is not an empty catalog and cannot invalidate saved navigation. */
export function useProjectScopeRestore({
  ready,
  snapshot,
  scope,
  busy,
  changeScope,
}: {
  ready: boolean;
  snapshot: ProjectSnapshot;
  scope: string;
  busy: boolean;
  changeScope: (scope: string) => Promise<boolean>;
}) {
  const initialized = useRef(false);
  useEffect(() => {
    if (!ready || initialized.current) return;
    initialized.current = true;
    // Recent is a list filter, so retain the catalog's active workspace.
    if (scope === "recent") return;
    const saved =
      scope === "independent" ||
      snapshot.items.some((item) => item.id === scope)
        ? scope
        : "recent";
    if (snapshot.activeId !== (saved === "recent" ? "independent" : saved))
      void changeScope(saved);
  }, [ready, snapshot, scope, changeScope]);
  useEffect(() => {
    if (
      ready &&
      !busy &&
      scope !== "recent" &&
      scope !== "independent" &&
      !snapshot.items.some((item) => item.id === scope)
    )
      void changeScope("recent");
  }, [ready, snapshot, scope, busy, changeScope]);
}
