import type * as fs from "node:fs/promises";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import type { BrowserLoopbackTarget } from "@yomni/contracts";
import { isRemotePath, remotePath } from "./workspace-path";

const optionalOperations = new AsyncLocalStorage<boolean>();
export function withOptionalRemoteOperations<T>(operation: () => T): T {
  return optionalOperations.run(true, operation);
}
export function optionalRemoteOperations(): boolean {
  return optionalOperations.getStore() === true;
}
export function assertOptionalRemoteConnection(connected: boolean): void {
  if (optionalRemoteOperations() && !connected)
    throw Object.assign(
      new Error(
        "SSH_WORKSPACE_OFFLINE: optional workspace material is unavailable",
      ),
      { code: "SSH_WORKSPACE_OFFLINE" },
    );
}
export function isWorkspaceDisconnected(path?: string): boolean {
  if (!isRemotePath(path)) return false;
  try {
    return remoteTransport().connected?.(remotePath(path).profileId) === false;
  } catch {
    return true;
  }
}

export interface WorkspacePty {
  readonly pid: number;
  readonly cols: number;
  readonly rows: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  /** Opaque identity of this PTY's current remote connection, if still open. */
  remoteConnection?(): object | undefined;
  /** Forward a browser loopback address through this PTY's existing connection. */
  forwardLoopback?(target: BrowserLoopbackTarget, signal: AbortSignal): Promise<number>;
  kill(signal?: string): void;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): {
    dispose(): void;
  };
}
export interface RemoteWorkspaceTransport {
  directory?(root: string, input?: string): Promise<string>;
  connected?(profileId: string): boolean;
  file(operation: string, args: unknown[]): Promise<unknown>;
  spawn(
    executable: string,
    args: readonly string[],
    options: SpawnOptions,
  ): ChildProcess;
  pty(cwd: string, cols: number, rows: number): Promise<WorkspacePty>;
}
// Explicit plugin setup binds only this plugin's bundled SDK instance.
let moduleTransport: RemoteWorkspaceTransport | undefined;
export function bindWorkspaceTransport(
  transport: RemoteWorkspaceTransport,
): () => void {
  if (moduleTransport)
    throw new Error(
      "Workspace services are already connected for this plugin activation",
    );
  moduleTransport = transport;
  return () => {
    if (moduleTransport === transport) moduleTransport = undefined;
  };
}
/** Explicit local port for standalone algorithm tests; product plugins use workspaceServices. */
export function installRemoteWorkspaceTransport(
  transport: RemoteWorkspaceTransport,
): () => void {
  return bindWorkspaceTransport(transport);
}
export function remoteTransport(): RemoteWorkspaceTransport {
  if (moduleTransport) return moduleTransport;
  throw new Error(
    "Enable an SSH workspace provider and connect this plugin's declared workspace services",
  );
}
export type WorkspaceFileSystem = typeof fs;
