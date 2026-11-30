import { useCallback, useState } from "react";

export const SIDEBAR_COLLAPSE_WIDTH = 720;
export const RIGHT_PANEL_COLLAPSE_WIDTH = 960;

/** Keep the user's open preference separate from temporary space constraints. */
export function useResponsivePanelVisibility(
  preferredOpen: boolean,
  constrained: boolean,
) {
  const [override, setOverride] = useState({ constrained, revealed: false });
  // HTML fullscreen temporarily resizes the native window. Keep the user's
  // panel choice for the window they return to when fullscreen ends.
  const layoutConstrained = globalThis.document?.fullscreenElement
    ? override.constrained
    : constrained;
  if (override.constrained !== layoutConstrained) {
    setOverride({ constrained: layoutConstrained, revealed: false });
  }
  const visible =
    preferredOpen &&
    (!layoutConstrained ||
      (override.constrained === layoutConstrained && override.revealed));
  const reveal = useCallback(() => {
    setOverride((current) => ({ ...current, revealed: true }));
  }, []);
  return { visible, reveal };
}
