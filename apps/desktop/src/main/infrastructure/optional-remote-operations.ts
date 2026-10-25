import { AsyncLocalStorage } from "node:async_hooks";
import { isRemotePath, remotePath } from "@anypal/plugin-sdk/workspace-path";
import { remoteTransport } from "@anypal/plugin-sdk/workspace-transport";

const optional = new AsyncLocalStorage<boolean>();

/** Automatic context/discovery may use an existing connection, but never wait for login. */
export function withOptionalRemoteOperations<T>(operation: () => T): T {
  return optional.run(true, operation);
}

export function assertOptionalRemoteConnection(connected: boolean): void {
  if (optional.getStore() && !connected)
    throw Object.assign(
      new Error(
        "SSH_WORKSPACE_OFFLINE: optional workspace material is unavailable",
      ),
      { code: "SSH_WORKSPACE_OFFLINE" },
    );
}

/** Unknown availability remains usable for older transports without a status port. */
export function isWorkspaceDisconnected(path?: string): boolean {
  if (!isRemotePath(path)) return false;
  const { profileId } = remotePath(path!);
  try {
    return remoteTransport().connected?.(profileId) === false;
  } catch {
    return true;
  }
}
