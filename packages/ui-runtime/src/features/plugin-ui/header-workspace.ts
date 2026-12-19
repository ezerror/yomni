import { createContext } from "react";

// Private to host-rendered headers. Only publish the baseline to the owner
// of this exact request, never to another panel mounted inside it.
export const HeaderWorkspace = createContext<{
  request: object;
  observe(path?: string): void;
} | undefined>(undefined);

/** The admission and an invalidation can finish in either order. */
export function workspaceObserver(rebind: () => void) {
  let first: string | undefined;
  let changed = false;
  return (path = "") => {
    first ??= path;
    if (first === path || changed) return;
    changed = true;
    rebind();
  };
}
