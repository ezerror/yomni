import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import type { WorktreeOperations } from "@anypal/contracts/worktrees";
export * from "@anypal/contracts/worktrees";

export class WorktreesClient implements WorktreeOperations {
  constructor(
    private readonly handle: ServiceHandle,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new WorktreesClient(this.handle, scope);
  }
  private async call<T>(method: string, input: unknown): Promise<T> {
    return (await this.handle.call(method, input, this.scope)) as T;
  }
  available: WorktreeOperations["available"] = (repositoryResource) =>
    this.call("available", { repositoryResource });
  allocate: WorktreeOperations["allocate"] = (input) =>
    this.call("allocate", input);
  get: WorktreeOperations["get"] = (id) => this.call("get", { id });
  inspect: WorktreeOperations["inspect"] = (id) => this.call("inspect", { id });
  createBranch: WorktreeOperations["createBranch"] = (id, name) =>
    this.call("createBranch", { id, name });
  archive: WorktreeOperations["archive"] = (id) => this.call("archive", { id });
}
