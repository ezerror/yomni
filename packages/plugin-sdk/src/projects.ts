import type {
  Project,
  ProjectAppearance,
  ProjectDetailsPatch,
  ProjectCatalogEvent,
} from "@yomni/contracts";
import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import type { TaskSnapshot } from "@yomni/contracts";

export interface ProjectCloneInput {
  repository: string;
  parent: string;
  name: string;
  locale?: string;
  appearance?: ProjectAppearance;
}
export interface ProjectReceipt {id:string;created:boolean}
export interface ProjectCloneStatus extends Omit<TaskSnapshot, "error"> {
  path?: string;
  project?: ProjectReceipt;
  failure?:
    | "targetExists"
    | "gitUnavailable"
    | "authenticationFailed"
    | "repositoryUnavailable"
    | "cloneFailed";
}

/** Frontend projection transport; the projects plugin owns persistence and directory policy. */
export class ProjectsClient {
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
    appearance?: ProjectAppearance,
  ): Promise<ProjectReceipt | undefined> {
    return this.operations.call(
      "importDirectory",
      {
        path,
        ...(displayName ? { displayName } : {}),
        ...(appearance ? { appearance } : {}),
      },
      scope,
    ) as Promise<ProjectReceipt | undefined>;
  }
  async createDirectory(
    parent: string,
    name: string,
    scope?: ServiceCallScope,
    appearance?: ProjectAppearance,
  ): Promise<ProjectReceipt | undefined> {
    return this.operations.call(
      "createDirectory",
      { parent, name, ...(appearance ? { appearance } : {}) },
      scope,
    ) as Promise<ProjectReceipt | undefined>;
  }
  cloneRepository(
    input: ProjectCloneInput,
    scope?: ServiceCallScope,
  ): Promise<ProjectCloneStatus> {
    return this.operations.call(
      "cloneRepository",
      input,
      scope,
    ) as Promise<ProjectCloneStatus>;
  }
  cloneStatus(
    id: string,
    scope?: ServiceCallScope,
  ): Promise<ProjectCloneStatus> {
    return this.catalog.call(
      "cloneStatus",
      { id },
      scope,
    ) as Promise<ProjectCloneStatus>;
  }
  async cancelClone(id: string, scope?: ServiceCallScope): Promise<void> {
    await this.operations.call("cancelClone", { id }, scope);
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
  async update(
    id: string,
    patch: ProjectDetailsPatch,
    scope?: ServiceCallScope,
  ): Promise<void> {
    await this.operations.call("update", { id, patch }, scope);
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
