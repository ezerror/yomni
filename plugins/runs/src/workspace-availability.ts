import { isRemotePath, remotePath } from "@anypal/plugin-sdk/workspace-path";
import { remoteTransport } from "@anypal/plugin-sdk/workspace-transport";

/** Optional discovery never asks a disconnected workspace to establish a connection. */
export function isWorkspaceDisconnected(path?: string): boolean {
  if (!isRemotePath(path)) return false;
  try {
    return remoteTransport().connected?.(remotePath(path!).profileId) === false;
  } catch {
    return true;
  }
}
