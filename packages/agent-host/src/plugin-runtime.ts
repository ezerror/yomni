import { PluginRuntime } from "@yomni/plugin-host";
import { ToolRegistry } from "@yomni/tool-runtime";
import { AgentContributions } from "./agent-contributions";
import type {
  PluginConfigApi,
  WebPagesApi,
  PluginPanelsApi,
  DesktopPluginCapabilities,
  AgentPluginCapabilities,
  ToolContext,
  PluginUiChange,
} from "@yomni/contracts";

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
    enabled: (id: string) => boolean,
    storagePath: (id: string) => Promise<string>,
    changed: (event: PluginUiChange) => void = () => {},
    config?: (id: string) => PluginConfigApi,
    webPages?: (id: string) => WebPagesApi,
    localData?: (
      id: string,
      signal: AbortSignal,
    ) => NonNullable<DesktopPluginCapabilities["localData"]>,
    panels?: (id: string) => PluginPanelsApi,
    extensions: readonly import("@yomni/plugin-host").PluginRuntimeExtension[] = [],
    executionEnabled: (id: string, projectId?: string) => boolean = enabled,
  ) {
    let runtime: PluginRuntime;
    const agent = new AgentContributions(
      tools,
      (id, project) => runtime.available(id) && executionEnabled(id, project),
      executionEnabled,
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
                ...(context.projectId === undefined
                  ? {}
                  : { projectId: context.projectId }),
                sessionId: context.sessionId,
                locale: "en",
              },
              [id],
            ),
          ),
      }),
      (owner, projectId) => runtime.lifetime(owner).signal,
      (context) => runtime.executionSignal(context),
      {
        canDemand: (id) => runtime.canDemand(id),
        demand: (id) => runtime.demand(id),
      },
    );
    super(
      [
        agent,
        {
          context: (entry): DesktopPluginCapabilities => {
            const id = entry.source.manifest.id;
            const permissions = entry.source.manifest.permissions;
            return {
              ...(localData &&
              permissions.some((permission) =>
                ["yomni.storage.read", "yomni.storage.write"].includes(permission),
              )
                ? { localData: localData(id, entry.lifetime!.signal) }
                : {}),
              ...(webPages && permissions.includes("yomni.browser.control")
                ? { webPages: webPages(id) }
                : {}),
              ...(panels ? { panels: panels(id) } : {}),
            };
          },
        },
        {
          context: (entry): AgentPluginCapabilities => {
            const id = entry.source.manifest.id;
            const controller = entry.controller!;
            return {
              runBackground: (context, task) => {
                const current = runtime.commands.currentContext();
                const parent =
                  current &&
                  current.projectId === context.projectId &&
                  current.sessionId === context.sessionId &&
                  current.runId === context.runId &&
                  current.workspacePath === context.workspacePath &&
                  current.toolCallId === context.toolCallId
                    ? current
                    : null;
                const callers = parent
                  ? (runtime.commands.authority(parent)?.callers ?? [])
                  : [];
                const inherited = [...new Set(callers)].map(
                  (owner) => runtime.lifetime(owner).signal,
                );
                runtime.startTask({
                  owner: id,
                  title: context.label || entry.source.manifest.name,
                  binding: {
                    projectId: context.projectId,
                    sessionId: context.sessionId,
                    workspacePath: context.workspacePath,
                  },
                  scope: context.sessionId ? "session" : "project",
                  signal: AbortSignal.any([
                    controller.signal,
                    runtime.executionSignal(context),
                    ...inherited,
                  ]),
                  run: async ({ signal }) => {
                    await tools.withContext({ ...context, signal }, () =>
                      runtime.commands.withBackgroundContext(
                        { ...context, signal },
                        () => task(signal),
                        parent,
                      ),
                    );
                  },
                });
              },
            };
          },
        },
        ...extensions,
      ],
      enabled,
      storagePath,
      changed,
      config,
    );
    runtime = this;
    this.agent = agent;
  }
  backgroundTasks(): readonly import("@yomni/contracts").BackgroundTask[] {
    return this.tasks
      .list()
      .filter((t) => ["queued", "running", "cancelling"].includes(t.status))
      .map((t) => ({
        id: t.id,
        owner: t.owner,
        sessionId: t.binding.sessionId ?? "",
        ...(t.binding.projectId ? { projectId: t.binding.projectId } : {}),
        label: t.title,
        startedAt: t.startedAt ?? Date.now(),
        stopping: t.status === "cancelling",
      }))
      .concat(this.extensions.flatMap((e) => e.backgroundTasks?.() ?? []));
  }
  backgroundFailures(): readonly import("@yomni/contracts").BackgroundTaskFailure[] {
    return this.tasks
      .list()
      .filter((t) => t.status === "failed")
      .map((t) => ({
        id: t.id,
        owner: t.owner,
        sessionId: t.binding.sessionId ?? "",
        ...(t.binding.projectId ? { projectId: t.binding.projectId } : {}),
        label: t.title,
        failedAt: t.endedAt!,
      }));
  }
  dismissBackgroundFailure(id: string): void {
    this.tasks.dismiss(id);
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
