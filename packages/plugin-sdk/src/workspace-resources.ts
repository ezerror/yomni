import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import type {
  WorkspaceAllocateInput,
  WorkspaceCreateInput,
  WorkspaceLease,
  WorkspaceRegisterInput,
  WorkspaceRemovalReservation,
  WorkspaceResource,
  WorkspaceResourceId,
  WorkspaceResourceSnapshot,
  WorkspaceResourceUsage,
} from "@yomni/contracts/workspace-resources";
export * from "@yomni/contracts/workspace-resources";

export class ConversationFoldersClient {
  constructor(private readonly folders: ServiceHandle) {}
  list(scope: ServiceCallScope): Promise<readonly import("@yomni/contracts/workspace-resources").ConversationFolder[]> {
    return this.folders.call("list", {}, scope) as ReturnType<ConversationFoldersClient["list"]>;
  }
  async add(resourceId: string, scope: ServiceCallScope, displayName?: string) {
    await this.folders.call("add", { resourceId, ...(displayName ? {displayName} : {}) }, scope);
  }
  async remove(resourceId: string, scope: ServiceCallScope) {
    await this.folders.call("remove", { resourceId }, scope);
  }
}

/** Pure typed service consumer. Directory and lifetime policy remain with their owners. */
export class WorkspaceResourceClient {
  constructor(
    private readonly resources: ServiceHandle,
    private readonly leases?: ServiceHandle,
    private readonly removals?: ServiceHandle,
  ) {}
  list(scope?: ServiceCallScope): Promise<readonly WorkspaceResource[]> {
    return this.resources.call("list", {}, scope) as Promise<
      readonly WorkspaceResource[]
    >;
  }
  snapshot(scope?: ServiceCallScope): Promise<WorkspaceResourceSnapshot> {
    return this.resources.call(
      "snapshot",
      {},
      scope,
    ) as Promise<WorkspaceResourceSnapshot>;
  }
  register(
    input: WorkspaceRegisterInput,
    scope?: ServiceCallScope,
  ): Promise<WorkspaceResource> {
    return this.resources.call(
      "register",
      input,
      scope,
    ) as Promise<WorkspaceResource>;
  }
  allocate(
    input: WorkspaceAllocateInput = {},
    scope?: ServiceCallScope,
  ): Promise<WorkspaceResource> {
    return this.resources.call(
      "allocate",
      input,
      scope,
    ) as Promise<WorkspaceResource>;
  }
  create(
    input: WorkspaceCreateInput,
    scope?: ServiceCallScope,
  ): Promise<WorkspaceResource> {
    return this.resources.call(
      "create",
      input,
      scope,
    ) as Promise<WorkspaceResource>;
  }
  resolve(
    resource: WorkspaceResourceId,
    scope?: ServiceCallScope,
  ): Promise<WorkspaceResource> {
    return this.resources.call(
      "resolve",
      { resource },
      scope,
    ) as Promise<WorkspaceResource>;
  }
  busy(
    resource: WorkspaceResourceId,
    scope?: ServiceCallScope,
  ): Promise<WorkspaceResourceUsage> {
    return this.resources.call(
      "busy",
      { resource },
      scope,
    ) as Promise<WorkspaceResourceUsage>;
  }
  remove(
    resource: WorkspaceResourceId,
    scope?: ServiceCallScope,
  ): Promise<void> {
    return this.resources.call("remove", { resource }, scope).then(() => {});
  }
  acquire(
    resource: WorkspaceResourceId,
    scope?: ServiceCallScope,
  ): Promise<WorkspaceLease> {
    if (!this.leases)
      return Promise.reject(
        new Error("Workspace lease service is unavailable"),
      );
    return this.leases.call(
      "acquire",
      { resource },
      scope,
    ) as Promise<WorkspaceLease>;
  }
  reserveRemoval(
    resource: WorkspaceResourceId,
    scope?: ServiceCallScope,
  ): Promise<WorkspaceRemovalReservation> {
    if (!this.removals)
      return Promise.reject(
        new Error("Workspace reservation service is unavailable"),
      );
    return this.removals.call(
      "reserveRemoval",
      { resource },
      scope,
    ) as Promise<WorkspaceRemovalReservation>;
  }
  subscribe(
    scope?: ServiceCallScope,
  ): AsyncIterableIterator<WorkspaceResourceSnapshot> {
    return this.resources.subscribe(
      "changed",
      scope,
    ) as AsyncIterableIterator<WorkspaceResourceSnapshot>;
  }
}
