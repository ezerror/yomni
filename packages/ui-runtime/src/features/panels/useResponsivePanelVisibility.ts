import { useCallback, useState } from "react";

export const SIDEBAR_COLLAPSE_WIDTH = 720;
export const RIGHT_PANEL_COLLAPSE_WIDTH = 960;

/** Keep the user's open preference separate from temporary space constraints. */
export function useResponsivePanelVisibility(
  preferredOpen: boolean,
  constrained: boolean,
) {
  const [override, setOverride] = useState({ constrained, revealed: false });
  if (override.constrained !== constrained) {
    setOverride({ constrained, revealed: false });
  }
  const visible =
    preferredOpen &&
    (!constrained ||
      (override.constrained === constrained && override.revealed));
  const reveal = useCallback(() => {
    setOverride((current) => ({ ...current, revealed: true }));
  }, []);
  return { visible, reveal };
}
