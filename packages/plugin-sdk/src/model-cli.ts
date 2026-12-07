import type { ServiceHandle, ServiceCallScope } from "@yomni/contracts/plugin";
import type { AgentRuntime } from "@yomni/contracts/agent";
import type { StartRunInput } from "@yomni/contracts";
import type {
  AgentConnection,
  AgentConnectionInput,
  AgentLaunchCatalog,
  AgentLaunchCatalogInput,
  AgentLaunchPreferences,
  AgentLaunchResolution,
  AgentModel,
  CliDiscoveryInput,
  CliInstallation,
  CliResetOutcome,
  CliVersionStatus,
  ConnectionAdapterDescriptor,
  ConnectionInspection,
  ModelCliEvent,
  ModelCliRunInput,
  ResolveAgentLaunchInput,
} from "@yomni/contracts/model-cli";
export * from "@yomni/contracts/model-cli";

export class ModelConnectionTasksClient {
  constructor(
    private readonly service: ServiceHandle,
    private readonly scope?: ServiceCallScope,
  ) {}
  list() {
    return this.service.call("list", {}, this.scope) as Promise<
      readonly import("@yomni/contracts/model-cli").ModelTaskConnection[]
    >;
  }
  run(
    input: import("@yomni/contracts/model-cli").ModelConnectionTaskInput,
    context: import("@yomni/contracts").ToolContext,
  ) {
    const { signal, reportProgress: _progress, ...data } = context;
    return this.service.call(
      "run",
      { input, context: data },
      {
        ...this.scope,
        ...(context.projectId ? { projectId: context.projectId } : {}),
        sessionId: context.sessionId,
        signal,
      },
    ) as Promise<import("@yomni/contracts/model-cli").ConnectionTaskResult>;
  }
}

/** The provider is selected by its authoritative models-owner reference before constructing this consumer. */
export function modelCliRuntime(
  handle: ServiceHandle,
  profileId: string,
  input: Pick<StartRunInput, "selection" | "executionMode">,
): AgentRuntime {
  return {
    async *run(request) {
      request.signal.throwIfAborted();
      const {
        signal,
        recovery: _recovery,
        reportToolProgress: _progress,
        ...data
      } = request;
      const stream = handle.stream(
        "run",
        {
          profileId,
          selection: input.selection,
          ...(input.executionMode
            ? { executionMode: input.executionMode }
            : {}),
          request: data,
        } satisfies ModelCliRunInput,
        {
          signal,

          sessionId: request.sessionId,
          ...(request.projectId ? { projectId: request.projectId } : {}),
        },
      );
      let completed = false;
      try {
        for await (const event of stream) {
          signal.throwIfAborted();
          const value = event as ModelCliEvent;
          if (value.type === "completed") completed = true;
          yield value;
        }
        if (!completed)
          throw new Error("Native CLI service ended without a completed event");
      } finally {
        await stream.return?.();
      }
    },
  };
}
export class ModelCliClient {
  constructor(
    private readonly handles: {
      readonly catalog: ServiceHandle;
      readonly operations: ServiceHandle;
    },
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope): ModelCliClient {
    return new ModelCliClient(this.handles, { ...this.scope, ...scope });
  }
  launchCatalog(input: AgentLaunchCatalogInput = {}): Promise<AgentLaunchCatalog> {
    return this.handles.catalog.call("launchCatalog", input, this.scope) as Promise<AgentLaunchCatalog>;
  }
  saveLaunchPreferences(input: AgentLaunchPreferences): Promise<AgentLaunchCatalog> {
    return this.handles.operations.call("saveLaunchPreferences", input, this.scope) as Promise<AgentLaunchCatalog>;
  }
  installAgent(agentId: string, locale?: string): Promise<AgentLaunchCatalog> {
    return this.handles.operations.call("installAgent", { agentId, locale }, this.scope) as Promise<AgentLaunchCatalog>;
  }
  resolveLaunch(input: ResolveAgentLaunchInput): Promise<AgentLaunchResolution> {
    return this.handles.catalog.call("resolveLaunch", input, this.scope) as Promise<AgentLaunchResolution>;
  }
  adapters(): Promise<readonly ConnectionAdapterDescriptor[]> {
    return this.handles.catalog.call("adapters", {}, this.scope) as Promise<
      readonly ConnectionAdapterDescriptor[]
    >;
  }
  discover(input: CliDiscoveryInput = {}): Promise<readonly CliInstallation[]> {
    return this.handles.catalog.call("discover", input, this.scope) as Promise<
      readonly CliInstallation[]
    >;
  }
  discoveryChanges(scope?: ServiceCallScope): AsyncIterableIterator<unknown> {
    return this.handles.catalog.subscribe("discoveryChanged", { ...this.scope, ...scope });
  }
  list(): Promise<readonly AgentConnection[]> {
    return this.handles.catalog.call("list", {}, this.scope) as Promise<
      readonly AgentConnection[]
    >;
  }
  save(input: AgentConnectionInput): Promise<AgentConnection> {
    return this.handles.operations.call(
      "save",
      input,
      this.scope,
    ) as Promise<AgentConnection>;
  }
  inspect(id: string): Promise<ConnectionInspection> {
    return this.handles.operations.call(
      "inspect",
      { id },
      this.scope,
    ) as Promise<ConnectionInspection>;
  }
  checkVersion(id: string): Promise<CliVersionStatus> {
    return this.handles.catalog.call("checkVersion", { id }, this.scope) as Promise<CliVersionStatus>;
  }
  upgrade(id: string, installedVersion: string, latestVersion: string): Promise<CliVersionStatus> {
    return this.handles.operations.call("upgrade", { id, installedVersion, latestVersion }, this.scope) as Promise<CliVersionStatus>;
  }
  redeemResetCredit(id: string, token: string): Promise<CliResetOutcome> {
    return this.handles.operations.call("redeemResetCredit", { id, token }, this.scope) as Promise<CliResetOutcome>;
  }
  modelOptions(id: string, model: string, scope?: ServiceCallScope): Promise<AgentModel> {
    return this.handles.catalog.call(
      "modelOptions",
      { id, model },
      scope ? { ...this.scope, ...scope } : this.scope,
    ) as Promise<AgentModel>;
  }
  login(id: string): Promise<void> {
    return this.handles.operations
      .call("login", { id }, this.scope)
      .then(() => {});
  }
  logout(id: string): Promise<void> {
    return this.handles.operations
      .call("logout", { id }, this.scope)
      .then(() => {});
  }
  cancelLogin(id: string): Promise<void> {
    return this.handles.operations
      .call("cancelLogin", { id }, this.scope)
      .then(() => {});
  }
  remove(id: string): Promise<void> {
    return this.handles.operations
      .call("remove", { id }, this.scope)
      .then(() => {});
  }
}
