import type {
  Project,
  ProjectCatalogEvent,
  ProjectSnapshot,
  ServiceHandle,
} from "@anypal/contracts";
const clientError = (
  code: string,
  source: string,
  message: string,
  retryable: boolean,
) => Object.assign(new Error(message), { code, source, retryable });

/** Transitional projection shape; only the catalog owner supplies these values. */
interface ProjectProjection extends ProjectCatalogEvent {
  readonly pendingCleanupIds?: readonly string[];
}

/** Read projection and public operations; contains no repository or domain implementation. */
export interface ProjectAccess {
  initialize(): Promise<void>;
  snapshot(): ProjectSnapshot;
  versionedSnapshot(): ProjectCatalogEvent;
  onChanged(listener: (event: ProjectCatalogEvent) => void): () => void;
  get(id: string): Project;
  pendingPluginCleanupIds(): readonly string[];
  importDirectory(
    path: string,
    displayName?: string,
    signal?: AbortSignal,
  ): Promise<void>;
  createDirectory(
    parent: string,
    name: string,
    signal?: AbortSignal,
  ): Promise<void>;
  select(id: string, signal?: AbortSignal): Promise<void>;
  rename(id: string, name: string, signal?: AbortSignal): Promise<void>;
  relocate(id: string, path: string, signal?: AbortSignal): Promise<void>;
  assertLocalDirectory(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  removeForPluginCleanup(id: string): Promise<void>;
  markPluginCleanupDone(id: string): Promise<void>;
}

/** Test-only synchronous projection over public project services. Owns no project data. */
export class ProjectClient implements ProjectAccess {
  private current: ProjectProjection = {
    revision: -1,
    snapshot: { activeId: "default", items: [] },
  };
  private readonly listeners = new Set<(event: ProjectCatalogEvent) => void>();
  private catalog: ServiceHandle | undefined;
  private operations: ServiceHandle | undefined;
  private connection: AbortController | undefined;
  private observing: Promise<void> | undefined;
  private epoch = 0;

  async connect(
    catalog: ServiceHandle,
    operations: ServiceHandle,
  ): Promise<void> {
    const epoch = ++this.epoch;
    await this.detach();
    if (epoch !== this.epoch) throw new Error("Project connection superseded");
    const connection = new AbortController();
    this.connection = connection;
    this.catalog = catalog;
    this.operations = operations;
    this.current = {
      revision: -1,
      snapshot: { activeId: "default", items: [] },
    };
    const events = catalog.subscribe("changed", { signal: connection.signal });
    this.observing = (async () => {
      try {
        for await (const event of events) {
          if (connection.signal.aborted || this.connection !== connection)
            return;
          this.accept(event as ProjectProjection);
        }
      } catch (cause) {
        if (!connection.signal.aborted) {
          connection.abort(cause);
          console.warn("Project catalog observation ended", cause);
        }
      } finally {
        if (!connection.signal.aborted)
          connection.abort(new Error("Project catalog subscription closed"));
      }
    })();
    try {
      await this.refresh();
    } catch (cause) {
      if (this.connection === connection) await this.detach();
      throw cause;
    }
  }

  async initialize(): Promise<void> {
    if (!this.connection || this.current.revision < 0)
      throw new Error(
        "Connect the project catalog plugin before initializing its client",
      );
    this.connection.signal.throwIfAborted();
  }

  isConnected(): boolean {
    return (
      !!this.connection &&
      !this.connection.signal.aborted &&
      this.current.revision >= 0
    );
  }

  private accept(event: ProjectProjection): void {
    if (event.revision < this.current.revision) return;
    const changed = event.revision !== this.current.revision;
    this.current = structuredClone(event);
    if (changed)
      for (const listener of this.listeners) {
        try {
          listener(this.versionedSnapshot());
        } catch (cause) {
          console.warn("Project projection observer failed", cause);
        }
      }
  }

  private async refresh(): Promise<void> {
    const connection = this.connection;
    if (!connection || !this.catalog)
      throw new Error("Project catalog unavailable");
    const snapshot = await this.catalog.call(
      "snapshot",
      {},
      { signal: connection.signal },
    );
    connection.signal.throwIfAborted();
    if (this.connection === connection)
      this.accept(snapshot as ProjectProjection);
  }

  snapshot(): ProjectSnapshot {
    if (!this.connection || this.connection.signal.aborted)
      return { activeId: "", items: [] };
    return structuredClone(this.current.snapshot);
  }
  versionedSnapshot(): ProjectCatalogEvent {
    return { revision: this.current.revision, snapshot: this.snapshot() };
  }
  onChanged(listener: (event: ProjectCatalogEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  get(id: string): Project {
    if (!this.connection || this.connection.signal.aborted)
      throw clientError(
        "INVALID_STATE",
        "project-catalog",
        "Project catalog unavailable; enable the projects plugin and retry",
        true,
      );
    const found = this.current.snapshot.items.find(
      (project) => project.id === id,
    );
    if (!found)
      throw clientError(
        "NOT_FOUND",
        "project-catalog",
        "Project unavailable; refresh the project list",
        false,
      );
    return structuredClone(found);
  }

  pendingPluginCleanupIds(): readonly string[] {
    if (!this.connection || this.connection.signal.aborted) return [];
    return [...(this.current.pendingCleanupIds ?? [])];
  }

  private async write<T = void>(
    method: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const connection = this.connection;
    if (!connection || !this.operations)
      throw new Error("Project operations unavailable");
    const result = await this.operations.call(method, input, {
      signal: signal
        ? AbortSignal.any([signal, connection.signal])
        : connection.signal,
    });
    connection.signal.throwIfAborted();
    if (this.connection !== connection)
      throw new Error("Project connection superseded");
    await this.refresh();
    return result as T;
  }
  importDirectory(
    path: string,
    displayName?: string,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.write(
      "importDirectory",
      { path, ...(displayName ? { displayName } : {}) },
      signal,
    );
  }
  createDirectory(
    parent: string,
    name: string,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.write("createDirectory", { parent, name }, signal);
  }
  select(id: string, signal?: AbortSignal): Promise<void> {
    return this.write("select", { id }, signal);
  }
  rename(id: string, name: string, signal?: AbortSignal): Promise<void> {
    return this.write("rename", { id, name }, signal);
  }
  relocate(id: string, path: string, signal?: AbortSignal): Promise<void> {
    return this.write("relocate", { id, path }, signal);
  }
  assertLocalDirectory(id: string): Promise<void> {
    if (!this.catalog || !this.connection)
      return Promise.reject(new Error("Project catalog unavailable"));
    return this.catalog
      .call("assertLocalDirectory", { id }, { signal: this.connection.signal })
      .then(() => {});
  }
  remove(id: string): Promise<void> {
    return this.write("remove", { id });
  }
  removeForPluginCleanup(id: string): Promise<void> {
    return this.write("removeForCleanup", { id });
  }
  markPluginCleanupDone(id: string): Promise<void> {
    return this.write("acknowledgeCleanup", { id });
  }

  private async detach(): Promise<void> {
    const connection = this.connection;
    const observing = this.observing;
    connection?.abort(new Error("PROJECT_CLIENT_DISCONNECTED"));
    await observing;
    if (this.connection !== connection) return;
    this.catalog = undefined;
    this.operations = undefined;
    this.connection = undefined;
    this.observing = undefined;
  }
  async disconnect(): Promise<void> {
    const epoch = ++this.epoch;
    await this.detach();
    if (this.epoch !== epoch) return;
    this.current = { revision: -1, snapshot: { activeId: "", items: [] } };
  }
  async close(): Promise<void> {
    await this.disconnect();
    this.listeners.clear();
  }
}
