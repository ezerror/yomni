import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import type { SkillsOperations } from "@yomni/contracts/skills";
export * from "@yomni/contracts/skills";

export interface SkillsHandles {
  readonly catalog: ServiceHandle;
  readonly instructions?: ServiceHandle;
  readonly management?: ServiceHandle;
}
export class SkillsClient implements SkillsOperations {
  constructor(
    private readonly handles: SkillsHandles,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new SkillsClient(this.handles, scope);
  }
  private async call<T>(
    group: keyof SkillsHandles,
    method: string,
    input: unknown,
  ): Promise<T> {
    const handle = this.handles[group];
    if (!handle)
      throw new Error(
        "Enable the skills provider and grant access to this operation before trying again",
      );
    return (await handle.call(method, input, this.scope)) as T;
  }
  list: SkillsOperations["list"] = (discovery = {}) =>
    this.call("catalog", "list", discovery);
  market: SkillsOperations["market"] = (query = "", page, source) =>
    this.call("catalog", "market", {
      query,
      ...(page !== undefined ? { page } : {}),
      ...(source !== undefined ? { source } : {}),
    });
  refresh: SkillsOperations["refresh"] = (discovery = {}) =>
    this.call("catalog", "refresh", discovery);
  previewInstructions(id: string, revision: string, signal?: AbortSignal) {
    return this.withScope({ ...this.scope, ...(signal ? { signal } : {}) })
      .call<string>("catalog", "previewInstructions", { id, revision });
  }
  read: SkillsOperations["read"] = (id, revision, discovery = {}, execution) =>
    this.call("instructions", "read", {
      id,
      ...(revision ? { revision } : {}),
      ...discovery,
      ...(execution ? { execution } : {}),
    });
  resources: SkillsOperations["resources"] = (
    id,
    revision,
    discovery = {},
    execution,
  ) =>
    this.call("instructions", "resources", {
      id,
      ...(revision ? { revision } : {}),
      ...discovery,
      ...(execution ? { execution } : {}),
    });
  resource: SkillsOperations["resource"] = (
    id,
    path,
    offset = 0,
    revision,
    discovery = {},
    execution,
  ) =>
    this.call("instructions", "resource", {
      id,
      path,
      offset,
      ...(revision ? { revision } : {}),
      ...discovery,
      ...(execution ? { execution } : {}),
    });
  setEnabled: SkillsOperations["setEnabled"] = (ids, enabled, scope = {}) =>
    this.call("management", "setEnabled", { ids, enabled, scope });
  roots: SkillsOperations["roots"] = () => this.call("management", "roots", {});
  addRoot: SkillsOperations["addRoot"] = (path) =>
    this.call("management", "addRoot", { path });
  removeRoot: SkillsOperations["removeRoot"] = (id) =>
    this.call("management", "removeRoot", { id });
  resolve: SkillsOperations["resolve"] = (input) =>
    this.call("management", "resolve", input);
  preview: SkillsOperations["preview"] = (id, includeContents) =>
    this.call("management", "preview", {
      id,
      ...(includeContents ? { includeContents } : {}),
    });
  install: SkillsOperations["install"] = (id, target = {}) =>
    this.call("management", "install", { id, ...target });
  forget: SkillsOperations["forget"] = (id) =>
    this.call("management", "forget", { id });
}
