import type { PanelMenuRequest } from "@modera/contracts";

export function showPanelMenu(
  element: HTMLElement,
  request: Omit<PanelMenuRequest, "tokens">,
): Promise<string | null> {
  const style = getComputedStyle(element.closest(".mu-scope") ?? element);
  const tokens: Record<string, string> = {};
  for (const name of style) {
    if (name.startsWith("--mu-")) tokens[name] = style.getPropertyValue(name);
  }
  return window.modera.panelMenu.show({ ...request, tokens });
}
