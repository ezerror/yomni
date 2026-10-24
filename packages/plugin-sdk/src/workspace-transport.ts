import type * as fs from "node:fs/promises";
import type { ChildProcess, SpawnOptions } from "node:child_process";

export interface WorkspacePty {
  readonly pid: number;
  readonly cols: number;
  readonly rows: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): {
    dispose(): void;
  };
}
export interface RemoteWorkspaceTransport {
  connected?(profileId: string): boolean;
  file(operation: string, args: unknown[]): Promise<unknown>;
  spawn(
    executable: string,
    args: readonly string[],
    options: SpawnOptions,
  ): ChildProcess;
  pty(cwd: string, cols: number, rows: number): Promise<WorkspacePty>;
}
// Plugins bundle their SDK. A versioned symbol shares only this explicitly installed
// backend port across those copies; it never patches Node's local filesystem APIs.
const key = Symbol.for("pal.workspace-transport.v1");
type Registry = typeof globalThis & {
  [key]?: RemoteWorkspaceTransport;
};
export function installRemoteWorkspaceTransport(
  transport: RemoteWorkspaceTransport,
): () => void {
  const registry = globalThis as Registry;
  if (registry[key])
    throw new Error("Remote workspace transport already installed");
  registry[key] = transport;
  return () => {
    if (registry[key] === transport) delete registry[key];
  };
}
export function remoteTransport(): RemoteWorkspaceTransport {
  const registry = globalThis as Registry;
  const transport = registry[key];
  if (!transport)
    throw new Error(
      "SSH workspace unavailable; update the host and plugin SDK",
    );
  return transport;
}
export type WorkspaceFileSystem = typeof fs;
