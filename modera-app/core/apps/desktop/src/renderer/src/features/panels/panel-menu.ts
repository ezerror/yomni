import type { PanelMenuRequest } from "@modera/contracts";

export function showPanelMenu(
  request: PanelMenuRequest,
): Promise<string | null> {
  const style = getComputedStyle(
    document.querySelector(".mu-scope") ?? document.documentElement,
  );
  const tokens: Record<string, string> = {};
  for (const name of style)
    if (name.startsWith("--mu-")) tokens[name] = style.getPropertyValue(name);
  return window.modera.panelMenu.show({ ...request, tokens });
}
