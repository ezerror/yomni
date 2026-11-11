import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import type { PanelMenuRequest } from "@yomni/contracts";
import { readUiThemeTokens } from "@yomni/ui/provider";

export function showPanelMenu(
  request: PanelMenuRequest,
  platform: ApplicationPlatform,
): Promise<string | null> {
  const source =
    document.querySelector(".desktop-appearance") ?? document.documentElement;
  return platform.panelMenu.show({
    ...request,
    tokens: readUiThemeTokens(source),
  });
}

export async function showPanelTabList(
  request: PanelMenuRequest,
  onClose: (index: number) => void,
  owner: string,
  platform: ApplicationPlatform,
): Promise<string | null> {
  const stop = platform.panelMenu.onAction((event) => {
    if (event.owner !== owner) return;
    const index = request.items.findIndex(
      (item) => item.controls?.buttons[0]?.id === event.action,
    );
    if (index >= 0) onClose(index);
  });
  try {
    const source =
      document.querySelector(".desktop-appearance") ?? document.documentElement;
    return await platform.panelMenu.show(
      { ...request, tokens: readUiThemeTokens(source) },
      owner,
    );
  } finally {
    stop();
  }
}
