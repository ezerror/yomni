import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import type {
  AgentSupportOperations,
  AgentSupportWorkspaceEvent,
} from "@anypal/contracts/agent-support";
export * from "@anypal/contracts/agent-support";

export interface AgentSupportHandles {
  readonly context?: ServiceHandle;
  readonly prompts?: ServiceHandle;
  readonly hooks?: ServiceHandle;
  readonly lifecycle?: ServiceHandle;
  readonly changes?: ServiceHandle;
  readonly cleanupCatalog?: ServiceHandle;
  readonly cleanups?: ServiceHandle;
  readonly observations?: ServiceHandle;
  readonly workspace?: ServiceHandle;
}

/** Typed transport only; registries and retained captures live in their providing plugin. */
export class AgentSupportClient implements AgentSupportOperations {
  constructor(
    private readonly handles: AgentSupportHandles,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new AgentSupportClient(this.handles, scope);
  }
  private handle(alias: keyof AgentSupportHandles) {
    const handle = this.handles[alias];
    if (!handle)
      throw new Error(
        "Enable the required Agent support provider and grant its operation permissions",
      );
    return handle;
  }
  private async call<T>(
    alias: keyof AgentSupportHandles,
    method: string,
    input: unknown,
  ): Promise<T> {
    return (await this.handle(alias).call(method, input, this.scope)) as T;
  }
  collectContext: AgentSupportOperations["collectContext"] = (request) =>
    this.call("context", "collect", request);
  inspectPromptDocuments: AgentSupportOperations["inspectPromptDocuments"] =
    () => this.call("prompts", "inspect", {});
  collectPromptSections: AgentSupportOperations["collectPromptSections"] = (
    request,
  ) => this.call("prompts", "collect", request);
  transformPromptDocument: AgentSupportOperations["transformPromptDocument"] = (
    blocks,
    request,
  ) => this.call("prompts", "transformPromptDocument", { blocks, request });
  beforePrompt: AgentSupportOperations["beforePrompt"] = (request) =>
    this.call("hooks", "beforePrompt", request);
  sessionCreated: AgentSupportOperations["sessionCreated"] = (event) =>
    this.call("lifecycle", "sessionCreated", event);
  runFinished: AgentSupportOperations["runFinished"] = (event) =>
    this.call("lifecycle", "runFinished", event);
  beginChanges: AgentSupportOperations["beginChanges"] = (request) =>
    this.call("changes", "begin", request);
  finishChanges: AgentSupportOperations["finishChanges"] = (id) =>
    this.call("changes", "finish", { id });
  disposeChanges: AgentSupportOperations["disposeChanges"] = (id) =>
    this.call("changes", "dispose", { id });
  cleanupOwners: AgentSupportOperations["cleanupOwners"] = () =>
    this.call("cleanupCatalog", "owners", {});
  pendingCleanupOwners: AgentSupportOperations["pendingCleanupOwners"] = () =>
    this.call("cleanupCatalog", "pendingOwners", {});
  setPendingCleanups: AgentSupportOperations["setPendingCleanups"] = (owners) =>
    this.call("cleanups", "pending", { owners });
  deliverCleanup: AgentSupportOperations["deliverCleanup"] = (owner, event) =>
    this.call("cleanups", "deliver", { owner, event });
  observationOwners: AgentSupportOperations["observationOwners"] = (
    projectId,
  ) =>
    this.call(
      "observations",
      "owners",
      projectId === undefined ? {} : { projectId },
    );
  deliverObservation: AgentSupportOperations["deliverObservation"] = (
    owner,
    event,
    generation,
  ) => this.call("observations", "deliver", { owner, event, generation });
  scheduleObservations: AgentSupportOperations["scheduleObservations"] = (
    items,
  ) => this.call("observations", "schedule", { items });
  workspacePlan: AgentSupportOperations["workspacePlan"] = (request) =>
    this.call("workspace", "plan", request);
  prepareWorkspace: AgentSupportOperations["prepareWorkspace"] = (
    id,
    request,
  ) =>
    this.handle("workspace").stream(
      "prepare",
      { id, request },
      this.scope,
    ) as AsyncIterableIterator<AgentSupportWorkspaceEvent>;
}
