import type { PanelMenuRequest } from "@modera/contracts";
import { readUiThemeTokens } from "@modera/ui/provider";

export function showPanelMenu(
  request: PanelMenuRequest,
): Promise<string | null> {
  const source =
    document.querySelector(".desktop-appearance") ?? document.documentElement;
  return window.modera.panelMenu.show({
    ...request,
    tokens: readUiThemeTokens(source),
  });
}
