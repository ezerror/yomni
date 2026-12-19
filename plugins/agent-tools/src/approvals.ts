import { createHash, randomUUID } from "node:crypto";
import type {
  ApprovalMode,
  ToolApprovalRequest,
  ToolCall,
  ToolContext,
  SessionId,
  RunId,
} from "@yomni/contracts";
import type { ToolRegistry } from "@yomni/tool-runtime";
import type { AgentToolsApprovalSnapshot } from "@yomni/contracts/agent-tools";
import { approvalBoundary, isOfficeOperation, isDeclaredRead, isPublicWebRead } from "./approval-boundary";
import { ToolPreferences } from "./preferences";
interface Pending {
  external: boolean;
  consumer: string;
  registry: ToolRegistry | undefined;
  request: ToolApprovalRequest & { scopeKey: string };
  context: ToolContext;
  key: string | undefined;
  approvalVersion?: string;
  fixedMode?: ApprovalMode;
  decide?(allow: boolean): Promise<void>;
  finish(allow: boolean, error?: Error): void;
}
/** Approval state and remembered decisions belong to the tool owner, never to the UI. */
export class ToolApprovals {
  private readonly pending = new Map<string, Pending>();
  private readonly requestListeners = new Set<() => void>();

  // The inbox reflects pending decisions. Discovering a tool catalog or
  // editing preferences does not add or remove a pending request.
  subscribeRequests(listener: () => void) {
    this.requestListeners.add(listener);
    return () => {
      this.requestListeners.delete(listener);
    };
  }
  private pendingChanged() {
    this.changed();
    for (const listener of this.requestListeners) listener();
  }
  requests(): import("@yomni/contracts/notifications-entry").NotificationRequestItem[] {
    return [...this.pending.values()]
      .filter((item) => !item.context.signal.aborted)
      .map((item) => ({
        projectId: item.context.projectId,
        sessionId: item.context.sessionId,
        input: {
          key: `approval:${item.request.id}`,
          kind: "approval" as const,
          title: item.request.title,
          body: item.request.call.title ?? item.request.title,
          level: "warning" as const,
          pending: true,
          target: {
            type: "conversation" as const,
            sessionId: item.context.sessionId,
          },
          request: {
            id: item.request.id,
            runId: item.context.runId,
            detail: JSON.stringify(
              item.approvalVersion
                ? item.request.call.approvalPreview
                : item.request.call.input,
              null,
              2,
            )?.slice(0, 32000),
          },
        },
      }));
  }
  async respondRequest(
    raw: unknown,
    scope: import("@yomni/contracts").ServiceCallContext,
  ) {
    const value =
      raw as import("@yomni/contracts/notifications-entry").NotificationRequestResponse;
    scope.signal.throwIfAborted();
    const item = this.pending.get(value?.id);
    if (
      !item ||
      item.context.runId !== value.runId ||
      item.context.projectId !== scope.projectId ||
      item.context.sessionId !== scope.sessionId ||
      typeof value.value !== "boolean"
    )
      throw new Error("Approval is no longer pending");
    await this.resolve(value.id, value.value, false);
  }
  constructor(
    private readonly preferences: ToolPreferences,
    private readonly registry: () => ToolRegistry | undefined,
    private readonly scope: (context: ToolContext) => string,
    private readonly consumer: () => string,
    private readonly changed: () => void,
    private readonly readOnlyPermission: (permission: string) => boolean,
    private readonly shippedTool: (
      owner: string,
      definition: import("@yomni/contracts").ToolDefinition,
    ) => boolean = () => false,
  ) {}
  snapshot(
    scope?: Pick<ToolContext, "projectId" | "sessionId" | "runId">,
  ): AgentToolsApprovalSnapshot {
    const pending = [...this.pending.values()].filter(
      (item) =>
        !scope ||
        (!item.context.signal.aborted &&
          item.context.projectId === scope.projectId &&
          item.context.sessionId === scope.sessionId &&
          item.context.runId === scope.runId),
    );
    return {
      mode: this.preferences.effectiveMode(scope?.projectId),
      pending: pending.map((value) => structuredClone(value.request)),
      remembered: scope ? [] : this.preferences.remembered(),
    };
  }
  private lowRisk(call: ToolCall, registry = this.registry()) {
    const tool = registry?.get(call.name);
    return (
      !!tool &&
      tool.contribution.definition.requiredPermissions.length > 0 &&
      tool.contribution.definition.requiredPermissions.every((permission) =>
        this.readOnlyPermission(permission),
      )
    );
  }
  private key(
    call: ToolCall,
    context: ToolContext,
    scopeKey = this.scope(context),
    consumer = this.consumer(),
    registry = this.registry(),
    approvalVersion?: string,
  ) {
    const tool = registry?.get(call.name);
    if (!tool) return undefined;
    const boundary = approvalBoundary(
      call,
      context,
      tool.contribution.definition,
    );
    return JSON.stringify([
      consumer,
      scopeKey,
      context.projectId
        ? ["project", context.projectId]
        : ["session", context.sessionId],
      tool.ownerPluginId,
      createHash("sha256")
        .update(JSON.stringify(tool.contribution.definition))
        .digest("hex"),
      ...(approvalVersion
        ? ["content-version", approvalVersion]
        : ["grant-v2", boundary.kind, boundary.key]),
    ]);
  }
  async project(
    projectId: string,
    access: import("@yomni/contracts/agent-tools").ProjectAccess | null,
  ) {
    await this.preferences.setAccess(projectId, access);
    // Changing project preferences is not consent to a pending operation.
    this.changed();
  }
  async mode(mode: AgentToolsApprovalSnapshot["mode"]) {
    await this.preferences.setMode(mode);
    for (const item of this.pending.values())
      if (
        !this.preferences.access(item.context.projectId) &&
        !item.fixedMode &&
        !item.approvalVersion &&
        !item.decide &&
        (mode === "full" ||
          (mode === "smart" &&
            ((!item.external &&
              this.lowRisk(item.request.call, item.registry)) ||
              (!!item.key && this.preferences.has(item.key)))))
      )
        item.finish(true);
    this.changed();
  }
  async request(
    call: ToolCall,
    context: ToolContext,
    options: {
      title?: string;
      external?: boolean;
      scopeKey?: string;
      consumer?: string;
      approvalVersion?: string;
      fixedMode?: ApprovalMode;
      officeRun?: boolean;
      reopening?: boolean;
      park?: () => Promise<
        | {
            id: string;
            decide(allow: boolean): Promise<void>;
          }
        | undefined
      >;
    } = {},
  ): Promise<boolean> {
    if (context.signal.aborted) return Promise.resolve(false);
    const version = options.approvalVersion;
    if (version !== undefined && !/^[a-f0-9]{64}$/.test(version))
      throw new Error("The tool did not publish a valid approval version");
    const key =
      options.external || (!version && options.fixedMode === "ask")
        ? undefined
        : this.key(call, context, undefined, undefined, undefined, version);
    const remembered = Boolean(key && this.preferences.has(key));
    const mode =
      options.fixedMode ?? this.preferences.effectiveMode(context.projectId);
    const registered = this.registry()?.get(call.name);
    const definition = registered?.contribution.definition;
    const boundary = approvalBoundary(call, context, definition);
    const automaticRead =
      !options.external &&
      options.fixedMode !== "ask" &&
      registered &&
      definition &&
      definition.contextCategory !== "mcp" &&
      call.approvalPreview == null &&
      (this.lowRisk(call) || isPublicWebRead(call, definition) || isDeclaredRead(call, definition)) &&
      this.shippedTool(registered.ownerPluginId, definition);
    const office = options.officeRun && mode === "smart" &&
      this.preferences.access(context.projectId) !== "review" &&
      !options.external && !options.reopening && !options.fixedMode &&
      registered && definition && isOfficeOperation(call, definition, context) &&
      this.shippedTool(registered.ownerPluginId, definition);
    const editable =
      !options.fixedMode &&
      !options.external &&
      boundary.kind === "workspace" &&
      this.preferences.access(context.projectId) === "edit";
    const automatic =
      version !== undefined
        ? remembered
        : mode === "full" ||
          automaticRead ||
          office ||
          editable ||
          (remembered && (!options.fixedMode || mode === "smart")) ||
          (mode === "smart" && !options.external && this.lowRisk(call));
    if (!options.reopening && automatic) return true;
    const parked = options.park ? await options.park() : undefined;
    context.signal.throwIfAborted();
    if (options.reopening && !parked)
      throw new Error(
        "The pending action changed. Check the current state before continuing.",
      );
    const id = parked?.id ?? randomUUID();
    if (this.pending.has(id)) throw new Error("Approval is already pending");
    const registry = this.registry();
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (allow: boolean, error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        context.signal.removeEventListener("abort", cancel);
        this.pending.delete(id);
        this.pendingChanged();
        if (error) reject(error);
        else resolve(allow);
      };
      const cancel = () => finish(false);
      const timer = setTimeout(
        () =>
          finish(
            false,
            new Error("APPROVAL_TIMEOUT: no user decision was received"),
          ),
        120000,
      );
      timer.unref();
      this.pending.set(id, {
        external: options.external === true,
        consumer: this.consumer(),
        registry,
        context,
        key: options.reopening ? undefined : key,
        ...(parked ? { decide: parked.decide } : {}),
        ...(version === undefined ? {} : { approvalVersion: version }),
        ...(options.fixedMode ? { fixedMode: options.fixedMode } : {}),
        finish,
        request: {
          id,
          call: structuredClone(call),
          title:
            options.title ??
            registry?.get(call.name)?.contribution.definition.title ??
            call.name,
          sessionId: context.sessionId as SessionId,
          runId: context.runId as RunId,
          scopeKey: options.scopeKey ?? this.scope(context),
          ...(version === undefined || options.reopening
            ? {}
            : { rememberVersion: true as const }),
          ...(key && !options.reopening
            ? {
                rememberKind: boundary.kind,
                ...(boundary.target ? { rememberTarget: boundary.target } : {}),
                rememberScope: context.projectId
                  ? ("project" as const)
                  : ("session" as const),
              }
            : {}),
        },
      });
      context.signal.addEventListener("abort", cancel, { once: true });
      this.pendingChanged();
      if (context.signal.aborted) cancel();
    });
  }
  async resolve(id: string, allow: boolean, remember: boolean) {
    const item = this.pending.get(id);
    if (!item) throw new Error("Approval request is no longer pending");
    if (remember && !allow)
      throw new Error("Only an allowed decision can be remembered");
    if (remember && !item.key)
      throw new Error("This tool cannot be remembered");
    if (item.decide) await item.decide(allow);
    if (remember) {
      await this.preferences.remember(
        {
          id: randomUUID(),
          key: item.key!,
          scopeKey: item.request.scopeKey,
          name: item.request.call.name,
          title: item.request.title,
          ...(item.request.rememberKind && !item.approvalVersion
            ? { kind: item.request.rememberKind }
            : {}),
          ...(item.request.rememberTarget
            ? { target: item.request.rememberTarget }
            : {}),
          scope: item.context.projectId ? "project" : "session",
          scopeId: item.context.projectId ?? item.context.sessionId,
        },
        () =>
          this.pending.get(id) === item &&
          !item.context.signal.aborted &&
          this.key(
            item.request.call,
            item.context,
            item.request.scopeKey,
            item.consumer,
            item.registry,
            item.approvalVersion,
          ) === item.key,
      );
    }
    if (this.pending.get(id) === item) item.finish(allow);
  }
  async revoke(id: string) {
    await this.preferences.revoke(id);
    this.changed();
  }
  close() {
    for (const item of this.pending.values()) item.finish(false);
    this.requestListeners.clear();
  }
}
