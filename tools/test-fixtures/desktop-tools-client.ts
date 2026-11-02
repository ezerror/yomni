import type {
  ConfigurationScope,
  ToolApprovalRequest,
  ToolCall,
  ToolContext,
  ToolLoadingMode,
} from "@anypal/contracts";
import type { AgentToolsApprovalSnapshot } from "@anypal/contracts/agent-tools";
import { preferenceScopeKey } from "@anypal/contracts/preference-scope";
import { AgentToolsClient } from "@anypal/plugin-sdk/agent-tools";

const preferenceScope = (scope?: ConfigurationScope) => ({
  ...(scope?.projectId ? { projectId: scope.projectId } : {}),
  ...(scope?.sessionId ? { sessionId: scope.sessionId } : {}),
});
/** Read projection and UI transport only; never constructs a registry, executor or approval store. */
export class DesktopToolsClient {
  private current: AgentToolsApprovalSnapshot = {
    mode: "ask",
    pending: [],
    remembered: [],
  };
  private connection: AbortController | undefined;
  private connecting: Promise<void> | undefined;
  onPending?: (request: ToolApprovalRequest) => void;
  onSettled?: (id: string, request: ToolApprovalRequest) => void;
  constructor(readonly client: AgentToolsClient) {}
  isConnected() {
    return !!this.connection && !this.connection.signal.aborted;
  }
  connect(): Promise<void> {
    if (this.isConnected()) return Promise.resolve();
    if (this.connecting) return this.connecting;
    const connection = new AbortController();
    this.connection = connection;
    const task = (async () => {
      const events = this.client.changes(connection.signal);
      let pending = events.next();
      void pending.catch(() => {});
      try {
        const snapshot = await this.client.approvals();
        if (this.connection !== connection || connection.signal.aborted) return;
        this.accept(snapshot);
        void (async () => {
          try {
            for (;;) {
              const event = await pending;
              if (event.done || connection.signal.aborted) return;
              pending = events.next();
              void pending.catch(() => {});
              const value = await this.client.approvals();
              if (this.connection !== connection || connection.signal.aborted)
                return;
              this.accept(value);
            }
          } catch (error) {
            if (!connection.signal.aborted)
              console.warn("Tool approval projection disconnected", error);
          } finally {
            connection.abort();
            if (this.connection === connection)
              this.accept({ mode: "ask", pending: [], remembered: [] });
            await events.return?.();
          }
        })();
      } catch (error) {
        connection.abort();
        await events.return?.();
        throw error;
      }
    })();
    this.connecting = task.finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }
  private accept(snapshot: AgentToolsApprovalSnapshot) {
    const previous = this.current;
    this.current = structuredClone(snapshot);
    for (const item of snapshot.pending)
      if (!previous.pending.some((old) => old.id === item.id))
        this.onPending?.(item);
    for (const item of previous.pending)
      if (!snapshot.pending.some((next) => next.id === item.id))
        this.onSettled?.(item.id, item);
  }
  mode() {
    return this.current.mode;
  }
  list() {
    return structuredClone(this.current.pending);
  }
  remembered() {
    return structuredClone(this.current.remembered);
  }
  async setMode(mode: AgentToolsApprovalSnapshot["mode"]) {
    await this.client.setApprovalMode(mode);
    this.accept(await this.client.approvals());
  }
  async resolve(id: string, allow: boolean, remember = false) {
    await this.client.resolveApproval(id, allow, remember);
    this.accept(await this.client.approvals());
  }
  async revoke(id: string) {
    await this.client.revokeApproval(id);
    this.accept(await this.client.approvals());
  }
  request(call: ToolCall, context: ToolContext, title?: string) {
    return this.client.requestApproval(call, context, title ? { title } : {});
  }
  settings(scope?: ConfigurationScope) {
    const target = preferenceScope(scope);
    return this.client.settings({
      scope: target,
      scopeKey: preferenceScopeKey(target),
    });
  }
  async setLoadingMode(
    ids: readonly string[],
    mode: ToolLoadingMode | null,
    scope?: ConfigurationScope,
  ) {
    const target = preferenceScope(scope);
    await this.client
      .withScope(target)
      .setLoadingMode(ids, mode, preferenceScopeKey(target));
  }
  async setEnabled(
    ids: readonly string[],
    enabled: boolean | null,
    owner: boolean,
    scope?: ConfigurationScope,
  ) {
    if (!owner)
      return this.setLoadingMode(
        ids,
        enabled === null ? null : enabled ? "on-demand" : "off",
        scope,
      );
    const target = preferenceScope(scope);
    for (const id of ids)
      await this.client
        .withScope(target)
        .setOwnerEnabled(id, enabled, preferenceScopeKey(target));
  }
  close() {
    this.connection?.abort();
    this.connection = undefined;
    this.accept({ mode: "ask", pending: [], remembered: [] });
  }
}
export interface ToolApprovalClient {
  list(): readonly ToolApprovalRequest[];
  resolve(id: string, allow: boolean, remember?: boolean): Promise<void>;
  request(
    call: ToolCall,
    context: ToolContext,
    title?: string,
  ): Promise<boolean>;
  mode(): AgentToolsApprovalSnapshot["mode"];
  setMode(mode: AgentToolsApprovalSnapshot["mode"]): Promise<void>;
  remembered(): readonly import("@anypal/contracts").RememberedToolApproval[];
  revoke(id: string): Promise<void>;
}
