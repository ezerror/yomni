import type { ServiceHandle, ServiceCallScope } from "@anypal/contracts/plugin";
import type {
  SshConnectionsApi,
  SshProfile,
  SshProfileInput,
  SshHostKeyChallenge,
} from "@anypal/contracts/ssh";
export * from "@anypal/contracts/ssh";

/** Browser-safe SSH profile and connection client. Workspace I/O has separate backend services. */
export class SshClient implements SshConnectionsApi {
  constructor(
    private readonly handles: {
      readonly catalog: ServiceHandle;
      readonly management?: ServiceHandle;
      readonly operations?: ServiceHandle;
    },
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new SshClient(this.handles, scope);
  }
  private call<T>(
    group: keyof SshClient["handles"],
    method: string,
    input: unknown = {},
  ): Promise<T> {
    const handle = this.handles[group];
    if (!handle)
      return Promise.reject(
        new Error("Enable SSH connections and grant access before continuing"),
      );
    return handle.call(method, input, this.scope) as Promise<T>;
  }
  list() {
    return this.call<readonly SshProfile[]>("catalog", "list");
  }
  save(input: SshProfileInput, id?: string) {
    return this.call<SshProfile>("management", "save", {
      input,
      ...(id ? { id } : {}),
    });
  }
  remove(id: string) {
    return this.call<void>("management", "remove", { id });
  }
  importConfig(alias: string) {
    return this.call<SshProfileInput>("management", "importConfig", { alias });
  }
  connect(id: string, secret?: string) {
    return this.call<void>("operations", "connect", {
      id,
      ...(secret !== undefined ? { secret } : {}),
    });
  }
  disconnect(id: string) {
    return this.call<void>("operations", "disconnect", { id });
  }
  browse(id: string, path?: string) {
    return this.call<{ path: string; directories: string[] }>(
      "operations",
      "browse",
      { id, ...(path ? { path } : {}) },
    );
  }
  changes(signal?: AbortSignal) {
    return this.handles.catalog.subscribe("changed", {
      ...this.scope,
      ...(signal ? { signal } : {}),
    }) as AsyncIterableIterator<number>;
  }
  trust(id: string, accepted: boolean) {
    return this.call<void>("operations", "trust", { id, accepted });
  }
  trustRequests(signal?: AbortSignal) {
    if (!this.handles.operations)
      throw new Error(
        "Enable SSH connections before confirming a server identity",
      );
    return this.handles.operations.subscribe("hostKey", {
      ...this.scope,
      ...(signal ? { signal } : {}),
    }) as AsyncIterableIterator<SshHostKeyChallenge>;
  }
}
