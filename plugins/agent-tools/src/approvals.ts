import { createHash, randomUUID } from "node:crypto";
import type {
  ToolApprovalRequest,
  ToolCall,
  ToolContext,
  SessionId,
  RunId,
} from "@yomni/contracts";
import type { ToolRegistry } from "@yomni/tool-runtime";
import type { AgentToolsApprovalSnapshot } from "@yomni/contracts/agent-tools";
import { ToolPreferences } from "./preferences";
interface Pending {
  external: boolean;
  consumer: string;
  registry: ToolRegistry | undefined;
  request: ToolApprovalRequest & { scopeKey: string };
  context: ToolContext;
  key: string | undefined;
  finish(allow: boolean, error?: Error): void;
}
/** Approval state and remembered decisions belong to the tool owner, never to the UI. */
export class ToolApprovals {
  private readonly pending = new Map<string, Pending>();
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
            detail: JSON.stringify(item.request.call.input, null, 2)?.slice(
              0,
              32000,
            ),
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
  ) {}
  snapshot(): AgentToolsApprovalSnapshot {
    return {
      mode: this.preferences.mode,
      pending: [...this.pending.values()].map((value) =>
        structuredClone(value.request),
      ),
      remembered: this.preferences.remembered(),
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
  ) {
    const tool = registry?.get(call.name);
    if (!tool) return undefined;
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
    ]);
  }
  async mode(mode: AgentToolsApprovalSnapshot["mode"]) {
    await this.preferences.setMode(mode);
    for (const item of this.pending.values())
      if (
        mode === "full" ||
        (mode === "smart" &&
          ((!item.external && this.lowRisk(item.request.call, item.registry)) ||
            (!!item.key && this.preferences.has(item.key))))
      )
        item.finish(true);
    this.changed();
  }
  request(
    call: ToolCall,
    context: ToolContext,
    options: {
      title?: string;
      external?: boolean;
      scopeKey?: string;
      consumer?: string;
    } = {},
  ): Promise<boolean> {
    if (context.signal.aborted) return Promise.resolve(false);
    const key = options.external ? undefined : this.key(call, context);
    if (
      this.preferences.mode === "full" ||
      (this.preferences.mode === "smart" &&
        ((!options.external && this.lowRisk(call)) ||
          (!!key && this.preferences.has(key))))
    )
      return Promise.resolve(true);
    const id = randomUUID();
    const registry = this.registry();
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (allow: boolean, error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        context.signal.removeEventListener("abort", cancel);
        this.pending.delete(id);
        this.changed();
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
        key,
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
          ...(key
            ? {
                rememberScope: context.projectId
                  ? ("project" as const)
                  : ("session" as const),
              }
            : {}),
        },
      });
      context.signal.addEventListener("abort", cancel, { once: true });
      this.changed();
      if (context.signal.aborted) cancel();
    });
  }
  async resolve(id: string, allow: boolean, remember: boolean) {
    const item = this.pending.get(id);
    if (!item) throw new Error("Approval request is no longer pending");
    if (remember && !allow)
      throw new Error("Only an allowed decision can be remembered");
    if (remember) {
      if (!item.key) throw new Error("This tool cannot be remembered");
      await this.preferences.remember(
        {
          id: randomUUID(),
          key: item.key,
          scopeKey: item.request.scopeKey,
          name: item.request.call.name,
          title: item.request.title,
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
  }
}
