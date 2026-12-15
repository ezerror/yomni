import type {
  AgentToolExecutor,
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolInputPreview,
} from "@yomni/contracts";
import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import type {
  AgentToolsApprovalSnapshot,
  AgentToolsExecutionEvent,
  AgentToolsExecutionOpen,
  AgentToolsExecutionResult,
  AgentToolsExecutionSnapshot,
  AgentToolsSettings,
  AgentToolsPreferenceScope,
  AgentToolsPresentation,
} from "@yomni/contracts/agent-tools";
import type { ToolLoadingMode } from "@yomni/contracts";

export interface AgentToolsClientHandles {
  readonly catalog?: ServiceHandle;
  readonly execution?: ServiceHandle;
  readonly management?: ServiceHandle;
  readonly approvals?: ServiceHandle;
}
export class AgentToolsClient {
  constructor(
    private readonly handles: AgentToolsClientHandles,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new AgentToolsClient(this.handles, { ...this.scope, ...scope });
  }
  setToolsEnabled(
    tools: readonly string[],
    enabled: boolean | null,
    scope: AgentToolsPreferenceScope = {},
  ): Promise<void> {
    return this.handle("management").call(
      "setToolsEnabled",
      { tools, enabled, scope },
      this.scope,
    ) as Promise<void>;
  }
  requestApproval(
    call: ToolCall,
    context: ToolContext,
    options: {
      readonly title?: string;
      readonly scopeKey?: string;
      readonly profileId?: string;
    } = {},
  ): Promise<boolean> {
    const { signal, reportProgress: _progress, ...data } = context;
    return this.handle("approvals").call(
      "request",
      { call, context: data, ...options },
      {
        ...this.scope,
        ...(context.projectId ? { projectId: context.projectId } : {}),
        sessionId: context.sessionId,
        signal,
      },
    ) as Promise<boolean>;
  }
  approvalMode(run?: {
    readonly runId: string;
    readonly profileId: string;
  }): Promise<AgentToolsApprovalSnapshot["mode"]> {
    return this.handle("approvals").call("mode", run ?? {}, this.scope) as Promise<
      AgentToolsApprovalSnapshot["mode"]
    >;
  }
  private handle(alias: keyof AgentToolsClientHandles) {
    const handle = this.handles[alias];
    if (!handle)
      throw new Error(
        "Enable the Agent tools plugin and connect the declared service alias",
      );
    return handle;
  }
  settings(
    value?:
      | string
      | {
          readonly scopeKey?: string;
          readonly scope?: AgentToolsPreferenceScope;
        },
  ): Promise<AgentToolsSettings> {
    const input =
      typeof value === "string" ? { scopeKey: value } : (value ?? {});
    return this.handle("catalog").call("settings", input, {
      ...this.scope,
      ...("scope" in input ? input.scope : {}),
    }) as Promise<AgentToolsSettings>;
  }
  approvals(runId?: string): Promise<AgentToolsApprovalSnapshot> {
    return this.handle("catalog").call(
      "approvals",
      runId === undefined ? {} : { runId },
      this.scope,
    ) as Promise<AgentToolsApprovalSnapshot>;
  }
  view(
    input: import("@yomni/contracts/agent-tools").AgentToolViewInput,
    scope?: ServiceCallScope,
  ): Promise<import("@yomni/contracts/agent-tools").AgentToolView> {
    return this.handle("catalog").call("view", input, {
      ...this.scope,
      ...scope,
      sessionId: input.sessionId,
    }) as Promise<import("@yomni/contracts/agent-tools").AgentToolView>;
  }
  presentation(
    sessionId: string,
    callId: string,
    scope?: ServiceCallScope,
  ): Promise<AgentToolsPresentation> {
    return this.handle("catalog").call(
      "presentation",
      { sessionId, callId },
      { ...this.scope, ...scope, sessionId },
    ) as Promise<AgentToolsPresentation>;
  }
  changes(signal?: AbortSignal): AsyncIterableIterator<number> {
    return this.handle("catalog").subscribe("changed", {
      ...this.scope,
      ...(signal ? { signal } : {}),
    }) as AsyncIterableIterator<number>;
  }
  setLoadingMode(
    tool: string | readonly string[],
    mode: ToolLoadingMode | null,
    scopeKey?: string,
  ): Promise<void> {
    return this.handle("management").call(
      "setLoadingMode",
      {
        ...(typeof tool === "string" ? { tool } : { tools: [...tool] }),
        mode,
        ...(scopeKey !== undefined ? { scopeKey } : {}),
      },
      this.scope,
    ) as Promise<void>;
  }
  setOwnerEnabled(
    owner: string,
    enabled: boolean | null,
    scopeKey?: string,
  ): Promise<void> {
    return this.handle("management").call(
      "setOwnerEnabled",
      { owner, enabled, scopeKey },
      this.scope,
    ) as Promise<void>;
  }
  projectApprovals(projectId: string): Promise<AgentToolsApprovalSnapshot> {
    return this.handle("catalog").call("approvals", { projectId }, this.scope) as Promise<AgentToolsApprovalSnapshot>;
  }
  setProjectAccess(projectId: string, access: import("@yomni/contracts/agent-tools").ProjectAccess | null): Promise<void> {
    return this.handle("management").call("setApprovalMode", { projectId, access }, this.scope) as Promise<void>;
  }
  setApprovalMode(mode: AgentToolsApprovalSnapshot["mode"]): Promise<void> {
    return this.handle("management").call(
      "setApprovalMode",
      { mode },
      this.scope,
    ) as Promise<void>;
  }
  resolveApproval(id: string, allow: boolean, remember = false): Promise<void> {
    return this.handle("management").call(
      "resolveApproval",
      { id, allow, remember },
      this.scope,
    ) as Promise<void>;
  }
  revokeApproval(id: string): Promise<void> {
    return this.handle("management").call(
      "revokeApproval",
      { id },
      this.scope,
    ) as Promise<void>;
  }
  async openExecutor(
    context: ToolContext,
    options: Omit<AgentToolsExecutionOpen, "context" | "lifetime"> & {
      readonly lifetime?: AbortSignal;
    } = {},
  ): Promise<RemoteToolExecutor> {
    const { signal, reportProgress: _progress, ...data } = context;
    const handle = this.handle("execution");
    const lifetime = options.lifetime ?? signal;
    const scope = {
      ...this.scope,
      ...(context.projectId ? { projectId: context.projectId } : {}),
      sessionId: context.sessionId,
      signal,
    };
    const snapshot = (await handle.call(
      "open",
      { ...options, context: data, lifetime },
      scope,
    )) as AgentToolsExecutionSnapshot;
    return new RemoteToolExecutor(handle, snapshot, context, scope, lifetime);
  }
}

/** Per-run synchronous metadata is a projection of this run's validated public-service snapshot. */
export class RemoteToolExecutor implements AgentToolExecutor {
  private readonly completed = new Map<
    string,
    NonNullable<AgentToolsExecutionResult["completed"]>
  >();
  private readonly active = new Map<string, ToolCall>();
  private readonly previews = new Map<string, ToolCall>();
  private readonly controller = new AbortController();
  private current: AgentToolsExecutionSnapshot;
  private source: AgentToolsExecutionSnapshot;
  private sourceImmutable: boolean;
  constructor(
    private readonly handle: ServiceHandle,
    snapshot: AgentToolsExecutionSnapshot,
    private readonly context: ToolContext,
    private readonly scope: ServiceCallScope,
    private readonly lifetime: AbortSignal,
  ) {
    this.source = metadata(snapshot);
    this.sourceImmutable = immutableMetadata(this.source);
    this.current = freezeMetadata(structuredClone(this.source));
  }
  private updateSnapshot(snapshot: AgentToolsExecutionSnapshot) {
    if (
      this.sourceImmutable &&
      this.source.id === snapshot.id &&
      this.source.definitions === snapshot.definitions &&
      this.source.catalog === snapshot.catalog &&
      this.source.owners === snapshot.owners
    )
      return;
    this.source = metadata(snapshot);
    this.sourceImmutable = immutableMetadata(this.source);
    this.current = freezeMetadata(structuredClone(this.source));
  }
  private check(context = this.context) {
    this.controller.signal.throwIfAborted();
    this.lifetime.throwIfAborted();
    if (
      context.sessionId !== this.context.sessionId ||
      context.runId !== this.context.runId ||
      context.projectId !== this.context.projectId
    )
      throw new Error("Tool execution belongs to another run");
  }
  catalog(context?: ToolContext): readonly ToolDefinition[] {
    this.check(context);
    return this.current.catalog;
  }
  definitions(context?: ToolContext): readonly ToolDefinition[] {
    this.check(context);
    return this.current.definitions;
  }
  title(name: string): string {
    return (
      this.current.catalog.find(
        (tool) => tool.id === name || tool.id === name.replace(/-/g, "_"),
      )?.title ?? name
    );
  }
  hasWorkspaceEffects(name: string): boolean | undefined {
    const tool = this.current.catalog.find((tool) => tool.id === name);
    return tool?.workspaceEffects === "none"
      ? false
      : tool?.workspaceEffects === "input" || !tool
        ? true
        : undefined;
  }
  completedCall(sessionId: string, callId: string) {
    return sessionId === this.context.sessionId
      ? this.completed.get(callId)
      : undefined;
  }
  activeCall(sessionId: string, callId: string) {
    return sessionId === this.context.sessionId
      ? this.active.get(callId)
      : undefined;
  }
  previewCall(sessionId: string, callId: string) {
    return sessionId === this.context.sessionId
      ? this.previews.get(callId)
      : undefined;
  }
  ownsTool(owner: string, id: string, context = this.context) {
    this.check(context);
    return (
      this.current.owners[id] === owner &&
      this.current.catalog.some((tool) => tool.id === id)
    );
  }
  ownsActiveCall(owner: string, context: ToolContext) {
    this.check(context);
    const call = context.toolCallId && this.active.get(context.toolCallId);
    return !!call && this.ownsTool(owner, call.name, context);
  }
  async observeToolInput(
    call: { id: string; name: string; delta: string; reset?: boolean },
    context: ToolContext,
  ): Promise<ToolInputPreview | undefined> {
    this.check(context);
    if (call.reset) this.previews.delete(call.id);
    const preview = (await this.handle.call(
      "preview",
      { id: this.current.id, call },
      this.callScope(context),
    )) as ToolInputPreview | undefined;
    if (preview?.data)
      this.previews.set(call.id, {
        id: call.id,
        name: call.name,
        input: { __streamingPreview: preview },
      });
    return preview;
  }
  private callScope(context: ToolContext) {
    return {
      ...this.scope,
      signal: AbortSignal.any([
        this.controller.signal,
        this.lifetime,
        context.signal,
      ]),
    };
  }
  async execute(
    call: ToolCall,
    context: ToolContext,
    maxResultBytes?: number,
    maxResultTokens?: number,
  ): Promise<string> {
    this.check(context);
    this.previews.delete(call.id);
    const name =
      this.current.catalog.find(
        (tool) =>
          tool.id === call.name || tool.id === call.name.replace(/-/g, "_"),
      )?.id ?? call.name;
    if (this.active.has(call.id))
      throw new Error("This tool call is already executing");
    this.active.set(call.id, { ...call, name });
    const stream = this.handle.stream(
      "execute",
      { id: this.current.id, call, maxResultBytes, maxResultTokens },
      this.callScope(context),
    ) as AsyncIterableIterator<AgentToolsExecutionEvent>;
    let result: AgentToolsExecutionResult | undefined;
    try {
      for await (const event of stream) {
        if (event.type === "progress")
          await context.reportProgress?.(event.message);
        else if (event.type === "result") result = event.value;
      }
      if (!result) throw new Error("Tool execution ended without a result");
      this.updateSnapshot(result);
      if (result.completed)
        this.completed.set(call.id, structuredClone(result.completed));
      if (this.completed.size > 128)
        this.completed.delete(this.completed.keys().next().value!);
      return result.content;
    } finally {
      this.active.delete(call.id);
      await stream.return?.();
    }
  }
  async close(): Promise<void> {
    if (this.controller.signal.aborted) return;
    try {
      const { signal: _signal, ...scope } = this.scope;
      await this.handle.call("close", { id: this.current.id }, scope);
    } finally {
      this.controller.abort();
      this.completed.clear();
      this.active.clear();
      this.previews.clear();
    }
  }
}

function metadata(
  snapshot: AgentToolsExecutionSnapshot,
): AgentToolsExecutionSnapshot {
  return {
    id: snapshot.id,
    definitions: snapshot.definitions,
    catalog: snapshot.catalog,
    owners: snapshot.owners,
  };
}
function immutableMetadata(snapshot: AgentToolsExecutionSnapshot): boolean {
  const seen = new WeakSet<object>();
  const immutable = (value: unknown): boolean => {
    if (!value || typeof value !== "object" || seen.has(value)) return true;
    if (!Object.isFrozen(value)) return false;
    seen.add(value);
    return Object.values(value).every(immutable);
  };
  return Object.values(snapshot).every(immutable);
}
function freezeMetadata<T>(value: T, seen = new WeakSet<object>()): T {
  if (value && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    for (const child of Object.values(value)) freezeMetadata(child, seen);
    Object.freeze(value);
  }
  return value;
}
