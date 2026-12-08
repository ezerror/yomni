import { useCallback } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { usePluginUi } from "../features/plugin-ui/PluginUiProvider";

const imageMime = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["jfif", "image/jpeg"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
  ["bmp", "image/bmp"],
  ["ico", "image/x-icon"],
  ["avif", "image/avif"],
  ["svg", "image/svg+xml"],
]);

export function workspaceImageMime(path: string) {
  return imageMime.get(path.match(/\.([a-z]+)$/i)?.[1]?.toLowerCase() ?? "");
}

export function useWorkspaceImage(path: string) {
  const { filesystem } = useApplicationServices();
  const { actions, projectId, resolveProjectId, sessionId } = usePluginUi();
  const project = resolveProjectId(projectId);
  const resolveWorkspace = actions.resolveWorkspace;
  return useCallback(
    async (signal: AbortSignal) => {
      const mimeType = workspaceImageMime(path);
      const workspace = await resolveWorkspace(projectId, sessionId);
      signal.throwIfAborted();
      if (!mimeType || !workspace.path)
        throw new Error("Workspace image unavailable");
      const { bytes } = await filesystem
        .withScope({
          ...(project ? { projectId: project } : {}),
          ...(sessionId ? { sessionId } : {}),
          signal,
        })
        .readBytes({ workspacePath: workspace.path, path });
      return new Blob([new Uint8Array(bytes)], { type: mimeType });
    },
    [filesystem, path, project, projectId, resolveWorkspace, sessionId],
  );
}
