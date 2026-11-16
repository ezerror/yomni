import { randomUUID } from "node:crypto";
import { mkdir, realpath, rmdir, stat } from "@yomni/plugin-sdk/workspace-fs";
import { isRemotePath, join } from "@yomni/plugin-sdk/workspace-path";
import type { PluginLifetime, ServiceCallContext } from "@yomni/contracts";
import type {
  WorkspaceLease,
  WorkspaceResource,
  WorkspaceResourceSnapshot,
  WorkspaceRemovalReservation,
} from "@yomni/contracts/workspace-resources";
import { WorkspaceStore } from "./store";
interface LeaseEntry {
  readonly resource: string;
  readonly owner: string;
  readonly ownerSignal: AbortSignal;
  readonly controller: AbortController;
  readonly detach: () => void;
}
interface RemovalEntry {
  readonly token: symbol;
  readonly cancel: (reason?: unknown) => void;
}
export class WorkspaceResourceError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "BUSY" | "UNAVAILABLE",
    message: string,
  ) {
    super(message);
    this.name = "WorkspaceResourceError";
  }
}
const pathKey = (value: string) =>
  process.platform === "win32" && !isRemotePath(value)
    ? value.toLowerCase()
    : value;

/** Owns actual directory records and independent leases, without business identity enums. */
export class WorkspaceResources {
  private resources = new Map<string, WorkspaceResource>();
  private readonly leases = new Map<symbol, LeaseEntry>();
  private readonly removals = new Map<string, RemovalEntry>();
  private readonly listeners = new Set<
    (snapshot: ReturnType<WorkspaceResources["snapshot"]>) => void
  >();
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private revision = 0;
  private root: string;
  private readonly detachProvider: () => void;

  constructor(
    private readonly store: WorkspaceStore,
    root: string,
    private readonly lifetime: Pick<
      PluginLifetime,
      "generation" | "revokedSignal"
    >,
  ) {
    this.root = root;
    const abort = () => this.revokeAll(lifetime.revokedSignal.reason);
    lifetime.revokedSignal.addEventListener("abort", abort, { once: true });
    this.detachProvider = () =>
      lifetime.revokedSignal.removeEventListener("abort", abort);
  }
  async initialize(): Promise<void> {
    this.assertAvailable();
    await mkdir(this.root, { recursive: true });
    this.root = await this.directory(this.root);
    const saved = await this.store.load();
    this.assertAvailable();
    if (
      new Set(saved.map((resource) => pathKey(resource.path))).size !==
      saved.length
    )
      throw new Error("Duplicate workspace directory registration");
    this.resources = new Map(saved.map((resource) => [resource.id, resource]));
  }
  private assertAvailable(): void {
    if (this.closed || this.lifetime.revokedSignal.aborted)
      throw new WorkspaceResourceError(
        "UNAVAILABLE",
        "Workspace resource provider is unavailable",
      );
  }
  private async directory(path: string): Promise<string> {
    const canonical = await realpath(path);
    if (!(await stat(canonical)).isDirectory())
      throw new Error("Choose a directory");
    return canonical;
  }
  private get(resource: string): WorkspaceResource {
    const value = this.resources.get(resource);
    if (!value)
      throw new WorkspaceResourceError(
        "NOT_FOUND",
        "Workspace resource unavailable; register the directory again",
      );
    return value;
  }
  private serialize<T>(
    action: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    this.assertAvailable();
    const pending = this.queue.then(async () => {
      signal?.throwIfAborted();
      this.assertAvailable();
      return action();
    });
    this.queue = pending.catch(() => {});
    return pending;
  }
  defaultDirectory() {
    return this.root;
  }
  setDefaultDirectory(
    path: string,
    persist: (path: string) => Promise<void>,
    signal: AbortSignal,
  ) {
    return this.serialize(async () => {
      await mkdir(path, { recursive: true });
      const canonical = await this.directory(path);
      signal.throwIfAborted();
      await persist(canonical);
      this.root = canonical;
    }, signal);
  }
  snapshot(): WorkspaceResourceSnapshot {
    this.assertAvailable();
    return {
      revision: this.revision,
      resources: [...this.resources.values()].map((resource) => ({
        ...resource,
        leases: this.leaseCount(resource.id),
      })),
    };
  }
  list(): WorkspaceResource[] {
    return structuredClone([...this.resources.values()]);
  }
  onChanged(
    listener: (snapshot: ReturnType<WorkspaceResources["snapshot"]>) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private changed(): void {
    ++this.revision;
    if (this.closed || this.lifetime.revokedSignal.aborted) return;
    const snapshot = this.snapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch (cause) {
        console.warn("Workspace resource observer failed", cause);
      }
    }
  }
  private leaseCount(resource: string): number {
    return [...this.leases.values()].filter(
      (lease) => lease.resource === resource,
    ).length;
  }
  busy(resource: string) {
    this.assertAvailable();
    this.get(resource);
    const leases = this.leaseCount(resource);
    return { busy: leases > 0 || this.removals.has(resource), leases };
  }
  register(
    path: string,
    label?: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceResource> {
    return this.serialize(async () => {
      const canonical = await this.directory(path);
      signal?.throwIfAborted();
      const existing = [...this.resources.values()].find(
        (resource) => pathKey(resource.path) === pathKey(canonical),
      );
      if (existing) return structuredClone(existing);
      const resource: WorkspaceResource = {
        id: randomUUID(),
        path: canonical,
        managed: false,
        createdAt: new Date().toISOString(),
        ...(label ? { label } : {}),
      };
      await this.store.save([...this.resources.values(), resource]);
      this.resources.set(resource.id, resource);
      this.changed();
      return structuredClone(resource);
    }, signal);
  }
  allocate(label?: string, signal?: AbortSignal): Promise<WorkspaceResource> {
    return this.serialize(async () => {
      const id = randomUUID();
      return this.createResource(join(this.root, id), id, label, signal);
    }, signal);
  }
  create(
    parent: string,
    name: string,
    label?: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceResource> {
    const segment = name.trim();
    if (
      !segment ||
      /[<>:"/\\|?*\u0000-\u001f]/.test(segment) ||
      /[. ]$/.test(segment) ||
      segment === "." ||
      segment === ".." ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(segment)
    )
      return Promise.reject(new Error("Choose a valid directory name"));
    return this.serialize(
      async () =>
        this.createResource(
          join(await this.directory(parent), segment),
          randomUUID(),
          label,
          signal,
        ),
      signal,
    );
  }
  private async createResource(
    path: string,
    id: string,
    label?: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceResource> {
    await mkdir(path); // Exclusive: never reuse or overwrite an existing directory.
    try {
      const canonical = await this.directory(path);
      signal?.throwIfAborted();
      const resource: WorkspaceResource = {
        id,
        path: canonical,
        managed: true,
        createdAt: new Date().toISOString(),
        ...(label ? { label } : {}),
      };
      await this.store.save([...this.resources.values(), resource]);
      this.resources.set(id, resource);
      this.changed();
      return structuredClone(resource);
    } catch (cause) {
      // Only roll back this operation's still-empty allocation.
      await rmdir(path).catch(() => {});
      throw cause;
    }
  }
  resolve(resource: string, signal?: AbortSignal): Promise<WorkspaceResource> {
    return this.serialize(async () => {
      const record = this.get(resource);
      const canonical = await this.directory(record.path);
      if (pathKey(canonical) !== pathKey(record.path))
        throw new WorkspaceResourceError(
          "UNAVAILABLE",
          "Workspace directory changed; register its current location again",
        );
      return structuredClone(record);
    }, signal);
  }
  remove(resource: string, signal?: AbortSignal): Promise<void> {
    return this.serialize(async () => {
      this.get(resource);
      if (this.leaseCount(resource) || this.removals.has(resource))
        throw new WorkspaceResourceError(
          "BUSY",
          "Workspace directory is in use; stop its active operations before removing it",
        );
      await this.store.save(
        [...this.resources.values()].filter((entry) => entry.id !== resource),
      );
      this.resources.delete(resource);
      this.changed();
      // Unregistering a resource never recursively deletes its directory or files.
    }, signal);
  }
  acquire(
    resource: string,
    context: Pick<ServiceCallContext, "caller" | "ownerSignal" | "signal">,
  ): Promise<WorkspaceLease> {
    const ownerSignal = context.ownerSignal;
    if (!ownerSignal || context.caller === "host")
      return Promise.reject(
        new Error("Workspace leases require an activation-owned caller signal"),
      );
    return this.serialize(async () => {
      ownerSignal.throwIfAborted();
      const record = this.get(resource);
      if (this.removals.has(resource))
        throw new WorkspaceResourceError(
          "BUSY",
          "Workspace directory removal is in progress; retry after it finishes",
        );
      const canonical = await this.directory(record.path);
      context.signal.throwIfAborted();
      ownerSignal.throwIfAborted();
      this.assertAvailable();
      if (pathKey(canonical) !== pathKey(record.path))
        throw new WorkspaceResourceError(
          "UNAVAILABLE",
          "Workspace directory changed; register its current location again",
        );
      const token = Symbol("workspace-lease");
      const controller = new AbortController();
      const release = (
        reason: unknown = new Error("WORKSPACE_LEASE_RELEASED"),
      ) => {
        const active = this.leases.get(token);
        if (!active) return;
        this.leases.delete(token);
        active.detach();
        controller.abort(reason);
        this.changed();
      };
      const abort = () => release(ownerSignal.reason);
      ownerSignal.addEventListener("abort", abort, { once: true });
      this.leases.set(token, {
        resource,
        owner: context.caller,
        ownerSignal,
        controller,
        detach: () => ownerSignal.removeEventListener("abort", abort),
      });
      const assertActive = () => {
        controller.signal.throwIfAborted();
        ownerSignal.throwIfAborted();
        this.assertAvailable();
      };
      const lease: WorkspaceLease = Object.freeze({
        resource,
        owner: context.caller,
        generation: this.lifetime.generation,
        signal: controller.signal,
        get path() {
          assertActive();
          return record.path;
        },
        assertActive,
        release: () => release(),
      });
      this.changed();
      return lease;
    }, context.signal);
  }
  reserveRemoval(
    resource: string,
    context: Pick<ServiceCallContext, "caller" | "ownerSignal" | "signal">,
  ): Promise<WorkspaceRemovalReservation> {
    const ownerSignal = context.ownerSignal;
    if (!ownerSignal || context.caller === "host")
      return Promise.reject(
        new Error(
          "Workspace reservations require an activation-owned caller signal",
        ),
      );
    return this.serialize(async () => {
      ownerSignal.throwIfAborted();
      this.get(resource);
      if (this.leaseCount(resource) || this.removals.has(resource))
        throw new WorkspaceResourceError(
          "BUSY",
          "Workspace directory is in use; stop its active operations before removing it",
        );
      const token = Symbol("workspace-removal");
      const controller = new AbortController();
      let finishing = false;
      let cancelled = false;
      const detach = () => ownerSignal.removeEventListener("abort", abort);
      const clear = () => {
        if (this.removals.get(resource)?.token !== token) return;
        this.removals.delete(resource);
        detach();
        this.changed();
      };
      const cancel = (
        reason: unknown = new Error("WORKSPACE_REMOVAL_CANCELLED"),
      ) => {
        cancelled = true;
        controller.abort(reason);
        // An accepted atomic store commit keeps its fence until it settles.
        if (!finishing) clear();
      };
      const abort = () => cancel(ownerSignal.reason);
      const assertActive = () => {
        controller.signal.throwIfAborted();
        ownerSignal.throwIfAborted();
        this.assertAvailable();
        if (this.removals.get(resource)?.token !== token)
          throw new WorkspaceResourceError(
            "UNAVAILABLE",
            "Workspace reservation is no longer active",
          );
      };
      ownerSignal.addEventListener("abort", abort, { once: true });
      this.removals.set(resource, { token, cancel });
      const reservation: WorkspaceRemovalReservation = Object.freeze({
        resource,
        owner: context.caller,
        generation: this.lifetime.generation,
        signal: controller.signal,
        assertActive,
        cancel: () => cancel(),
        finish: () =>
          this.serialize(async () => {
            assertActive();
            finishing = true;
            try {
              await this.store.save(
                [...this.resources.values()].filter(
                  (entry) => entry.id !== resource,
                ),
              );
              this.resources.delete(resource);
              controller.abort(new Error("WORKSPACE_REMOVAL_FINISHED"));
              clear();
            } finally {
              finishing = false;
              if (cancelled) clear();
            }
          }),
      });
      this.changed();
      return reservation;
    }, context.signal);
  }
  private revokeAll(reason: unknown): void {
    for (const [token, lease] of this.leases) {
      this.leases.delete(token);
      lease.detach();
      lease.controller.abort(reason);
    }
    for (const removal of this.removals.values()) removal.cancel(reason);
  }
  async flush(): Promise<void> {
    await this.queue;
  }
  async close(): Promise<void> {
    this.closed = true;
    this.revokeAll(new Error("WORKSPACE_PROVIDER_CLOSED"));
    await this.queue;
    this.detachProvider();
    this.listeners.clear();
  }
}
