import type { Project, ProjectCatalogEvent } from "@anypal/contracts";
import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";

/** Frontend projection transport; the projects plugin owns persistence and directory policy. */
export class WorkbenchProjects {
  constructor(
    private readonly catalog: ServiceHandle,
    private readonly operations: ServiceHandle,
  ) {}

  async list(scope?: ServiceCallScope) {
    return (await this.snapshot(scope)).snapshot;
  }

  openers(id: string): Promise<{ id: string; label: string }[]> {
    return this.catalog.call("openers", { id }) as Promise<
      { id: string; label: string }[]
    >;
  }

  async openWith(id: string, opener: string): Promise<void> {
    await this.operations.call("openWith", { id, opener });
  }

  async reveal(id: string): Promise<void> {
    await this.operations.call("reveal", { id });
  }

  snapshot(scope?: ServiceCallScope): Promise<ProjectCatalogEvent> {
    return this.catalog.call(
      "snapshot",
      {},
      scope,
    ) as Promise<ProjectCatalogEvent>;
  }
  get(id: string, scope?: ServiceCallScope): Promise<Project> {
    return this.catalog.call("get", { id }, scope) as Promise<Project>;
  }
  changes(
    scope?: ServiceCallScope,
  ): AsyncIterableIterator<ProjectCatalogEvent> {
    return this.catalog.subscribe(
      "changed",
      scope,
    ) as AsyncIterableIterator<ProjectCatalogEvent>;
  }
  async importDirectory(
    path: string,
    displayName?: string,
    scope?: ServiceCallScope,
  ): Promise<void> {
    await this.operations.call(
      "importDirectory",
      { path, ...(displayName ? { displayName } : {}) },
      scope,
    );
  }
  async createDirectory(
    parent: string,
    name: string,
    scope?: ServiceCallScope,
  ): Promise<void> {
    await this.operations.call("createDirectory", { parent, name }, scope);
  }
  async select(id: string, scope?: ServiceCallScope): Promise<void> {
    await this.operations.call("select", { id }, scope);
  }
  async rename(
    id: string,
    name: string,
    scope?: ServiceCallScope,
  ): Promise<void> {
    await this.operations.call("rename", { id, name }, scope);
  }
  async relocate(
    id: string,
    path: string,
    scope?: ServiceCallScope,
  ): Promise<void> {
    await this.operations.call("relocate", { id, path }, scope);
  }
  async remove(id: string, scope?: ServiceCallScope): Promise<void> {
    await this.operations.call("remove", { id }, scope);
  }
}
