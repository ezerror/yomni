import { PluginRuntime } from "@anypal/plugin-host";
import { ToolRegistry } from "./tool-registry";
import { AgentContributions } from "./agent-contributions";
import type {
  PluginConfigApi,
  WebPagesApi,
  PluginPanelsApi,
  PluginContext,
  ToolContext,
  PluginUiChange,
} from "@anypal/contracts";

export class AgentPluginRuntime extends PluginRuntime {
  protected override withToolContext<T>(
    context: ToolContext,
    operation: () => T,
  ): T {
    return this.tools.withContext(context, operation);
  }
  readonly agent: AgentContributions;
  constructor(
    private readonly tools: ToolRegistry,
    enabled: (id: string, projectId?: string) => boolean,
    storagePath: (id: string) => Promise<string>,
    changed: (event: PluginUiChange) => void = () => {},
    config?: (id: string) => PluginConfigApi,
    webPages?: (id: string) => WebPagesApi,
    localData?: (
      id: string,
      signal: AbortSignal,
    ) => NonNullable<PluginContext["localData"]>,
    panels?: (id: string) => PluginPanelsApi,
    extensions: readonly import("@anypal/plugin-host").PluginRuntimeExtension[] = [],
  ) {
    let runtime: PluginRuntime;
    const agent = new AgentContributions(
      tools,
      (id, project) => runtime.available(id, project),
      enabled,
      changed,
      (owner, context) => ({
        execute: (id, input) =>
          tools.withContext(context, () =>
            runtime.commands.executeBound(
              owner,
              id,
              input,
              context,
              {
                id: `${owner}.run-changes`,
                projectId: context.projectId,
                sessionId: context.sessionId,
                locale: "en",
              },
              [id],
            ),
          ),
      }),
      (owner, projectId) => runtime.scopeSignal(owner, projectId),
    );
    super(
      [agent, ...extensions],
      enabled,
      storagePath,
      changed,
      config,
      webPages,
      localData,
      panels,
    );
    runtime = this;
    this.agent = agent;
  }
  get skills() {
    return this.agent.skills;
  }
  get context() {
    return this.agent.contextRegistry;
  }
  get promptSections() {
    return this.agent.promptSections;
  }
  get runHooks() {
    return this.agent.runHooks;
  }
  setCleanupPending(
    ...args: Parameters<AgentContributions["setCleanupPending"]>
  ) {
    return this.agent.setCleanupPending(...args);
  }
  sessionCleanupOwners() {
    return this.agent.sessionCleanupOwners();
  }
  cleanupSession(...args: Parameters<AgentContributions["cleanupSession"]>) {
    return this.agent.cleanupSession(...args);
  }
  observeRun(...args: Parameters<AgentContributions["observeRun"]>) {
    return this.agent.observeRun(...args);
  }
  observationSchedule(
    ...args: Parameters<AgentContributions["observationSchedule"]>
  ) {
    return this.agent.observationSchedule(...args);
  }
}
