import type { PluginUiRequest } from "@yomni/contracts";

export function terminalResourceBinding(
  request: PluginUiRequest,
  owner: string,
  terminalId: string,
  projectId = request.projectId,
) {
  return {
    owner,
    terminalId,
    terminalPanelId: request.id,
    ...(request.resource ? { terminalPanelResource: request.resource } : {}),
    ...(projectId && projectId !== "independent"
      ? { terminalPanelProjectId: projectId }
      : {}),
    ...(request.sessionId ? { terminalPanelSessionId: request.sessionId } : {}),
  };
}

export type TerminalResourceBinding = ReturnType<typeof terminalResourceBinding>;
