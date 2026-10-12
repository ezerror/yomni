import type { PanelMenuRequest } from "@modera/contracts";

export function showPanelMenu(
  request: PanelMenuRequest,
): Promise<string | null> {
  return window.modera.panelMenu.show(request);
}
