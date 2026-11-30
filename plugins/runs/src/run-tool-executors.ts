import type {
  AgentToolExecutor,
  ToolContext,
  ToolCall,
  ToolInputPreview,
} from "./domain";
import {
  AgentToolsClient,
  type RemoteToolExecutor,
} from "@yomni/plugin-sdk/agent-tools";
import type { PersistedToolWait } from "@yomni/contracts/run-state";

/** Private per-run tool projections. All execution and provider ownership are validated by the tools owner. */
export class RunToolExecutors implements AgentToolExecutor {
  private readonly entries = new Map<
    string,
    { context: ToolContext; promise: Promise<RemoteToolExecutor> }
  >();
  private readonly ready = new Map<string, RemoteToolExecutor>();
  constructor(
    private readonly client: () => AgentToolsClient,
    private readonly lifetime: AbortSignal,
    private readonly restrictions: () =>
      | {
          readonly permissionBudget?: readonly string[];
          readonly readOnly?: boolean;
        }
      | undefined = () => undefined,
  ) {}
  private key(context: ToolContext) {
    return JSON.stringify([
      context.projectId,
      context.sessionId,
      context.runId,
    ]);
  }
  async availableDefinitions(
    projectId: string | undefined,
    signal: AbortSignal,
  ) {
    const settings = await this.client()
      .withScope({ ...(projectId ? { projectId } : {}), signal })
      .settings({ scope: projectId ? { projectId } : {} });
    signal.throwIfAborted();
    return settings.tools
      .filter((tool) => tool.enabled)
      .map((tool) => tool.definition);
  }
  async open(context: ToolContext, resumeToolWait?: PersistedToolWait): Promise<void> {
    const key = this.key(context);
    if (this.entries.has(key)) {
      await this.entries.get(key)!.promise;
      return;
    }
    const inherited = this.restrictions();
    const options = {
      lifetime: AbortSignal.any([context.signal, this.lifetime]),
      ...(inherited ? { restrictions: structuredClone(inherited) } : {}),
      ...(resumeToolWait ? { resumeToolWait } : {}),
    };
    const promise = this.client().openExecutor(context, options);
    const entry = { context, promise };
    this.entries.set(key, entry);
    try {
      const executor = await promise;
      if (this.entries.get(key) === entry) this.ready.set(key, executor);
      else await executor.close();
    } catch (error) {
      if (this.entries.get(key) === entry) this.entries.delete(key);
      throw error;
    }
  }
  private get(context?: ToolContext): RemoteToolExecutor | undefined {
    if (context) return this.ready.get(this.key(context));
    if (this.ready.size === 1) return this.ready.values().next().value;
    return undefined;
  }
  // The local role facade and ToolCatalogExecutor need source definitions, not a second dispatcher projection.
  definitions(context?: ToolContext) {
    return this.get(context)?.catalog(context) ?? [];
  }
  catalog(context?: ToolContext) {
    return this.get(context)?.catalog(context) ?? [];
  }
  title(name: string) {
    return (
      [...this.ready.values()]
        .map((entry) => entry.title(name))
        .find((title) => title !== name) ?? name
    );
  }
  hasWorkspaceEffects(name: string, _input?: unknown, context?: ToolContext) {
    return this.get(context)?.hasWorkspaceEffects(name);
  }
  ownsTool(owner: string, id: string, context?: ToolContext) {
    return !!this.get(context)?.ownsTool(owner, id, context);
  }
  ownsActiveCall(owner: string, context: ToolContext) {
    return !!this.get(context)?.ownsActiveCall(owner, context);
  }
  completedCall(sessionId: string, callId: string) {
    return [...this.ready.values()]
      .map((entry) => entry.completedCall(sessionId, callId))
      .find(Boolean);
  }
  activeCall(sessionId: string, callId: string) {
    return [...this.ready.values()]
      .map((entry) => entry.activeCall(sessionId, callId))
      .find(Boolean);
  }
  previewCall(sessionId: string, callId: string) {
    return [...this.ready.values()]
      .map((entry) => entry.previewCall(sessionId, callId))
      .find(Boolean);
  }
  async observeToolInput(
    call: { id: string; name: string; delta: string; reset?: boolean },
    context: ToolContext,
  ): Promise<ToolInputPreview | undefined> {
    return this.get(context)?.observeToolInput(call, context);
  }
  async execute(
    call: ToolCall,
    context: ToolContext,
    maxBytes?: number,
    maxTokens?: number,
  ): Promise<string> {
    const executor = this.get(context);
    if (!executor)
      throw new Error(
        "Open the tools provider for this run before executing a tool",
      );
    return executor.execute(call, context, maxBytes, maxTokens);
  }
  async closeRun(context: ToolContext): Promise<void> {
    const key = this.key(context);
    const entry = this.entries.get(key);
    this.entries.delete(key);
    this.ready.delete(key);
    if (entry) await (await entry.promise).close();
  }
  async close(): Promise<void> {
    const entries = [...this.entries.values()];
    this.entries.clear();
    this.ready.clear();
    const results = await Promise.allSettled(
      entries.map(async (entry) => (await entry.promise).close()),
    );
    const errors = results
      .filter(
        (item): item is PromiseRejectedResult => item.status === "rejected",
      )
      .map((item) => item.reason);
    if (errors.length)
      throw new AggregateError(
        errors,
        "Run tool resources could not be released",
      );
  }
}
