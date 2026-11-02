import {
  preferenceScopeKey,
  preferenceScopeLayers,
} from "@anypal/contracts/preference-scope";
import type { ApprovalMode, ToolDefinition } from "@anypal/contracts";
import type { ToolLoadingMode } from "@anypal/contracts";
import type { AgentToolsRememberedApproval } from "@anypal/contracts/agent-tools";
import { readJson, writeJson } from "./private-json";
type Scope = {
  tools: Record<string, ToolLoadingMode>;
  owners: Record<string, boolean>;
};
export type Remembered = AgentToolsRememberedApproval & { key: string };
interface Data {
  mode: ApprovalMode;
  scopes: Record<string, Scope>;
  remembered: Remembered[];
  enabled: Record<string, Record<string, boolean>>;
}
export const DEFAULT_SCOPE = "";
export class ToolPreferences {
  private data: Data = { mode: "ask", scopes: {}, remembered: [], enabled: {} };
  private writes = Promise.resolve();
  constructor(private readonly path: string) {}
  async initialize() {
    this.data = await readJson(this.path, this.data);
  }
  enabledState(
    id: string,
    scope: { readonly projectId?: string; readonly sessionId?: string },
  ) {
    const direct = this.data.enabled[preferenceScopeKey(scope)];
    const override = direct && Object.hasOwn(direct, id) ? direct[id]! : null;
    for (const { key, source } of preferenceScopeLayers(scope)) {
      const values = this.data.enabled[key];
      if (values && Object.hasOwn(values, id)) {
        return {
          scopeEnabled: values[id]!,
          scopeSource: source,
          scopeOverride: override,
        };
      }
    }
    return {
      scopeEnabled: true,
      scopeSource: "default" as const,
      scopeOverride: override,
    };
  }
  enabled(
    id: string,
    scope: { readonly projectId?: string; readonly sessionId?: string },
  ) {
    return this.enabledState(id, scope).scopeEnabled;
  }
  setEnabled(
    ids: readonly string[],
    enabled: boolean | null,
    scope: { readonly projectId?: string; readonly sessionId?: string },
  ) {
    return this.write((data) => {
      const key = preferenceScopeKey(scope);
      const values = { ...(data.enabled[key] ?? {}) };
      for (const id of new Set(ids)) {
        if (enabled === null) delete values[id];
        else
          Object.defineProperty(values, id, {
            value: enabled,
            enumerable: true,
            writable: true,
            configurable: true,
          });
      }
      data.enabled[key] = values;
    });
  }
  get mode() {
    return this.data.mode;
  }
  scope(key: string) {
    return this.data.scopes[key];
  }
  loading(
    id: string,
    definition: ToolDefinition,
    key: string,
    context?: { projectId?: string; sessionId?: string },
  ) {
    for (const candidate of new Set([
      key,
      ...preferenceScopeLayers(context ?? {}).map((layer) => layer.key),
      DEFAULT_SCOPE,
    ])) {
      const mode = this.scope(candidate)?.tools[id];
      if (mode !== undefined) return mode;
    }
    return definition.loadingMode ?? "on-demand";
  }
  ownerEnabled(
    id: string,
    key: string,
    context?: { projectId?: string; sessionId?: string },
  ) {
    for (const candidate of new Set([
      key,
      ...preferenceScopeLayers(context ?? {}).map((layer) => layer.key),
      DEFAULT_SCOPE,
    ])) {
      const enabled = this.scope(candidate)?.owners[id];
      if (enabled !== undefined) return enabled;
    }
    return true;
  }
  remembered() {
    return this.data.remembered.map(({ key: _key, ...value }) => value);
  }
  has(key: string) {
    return this.data.remembered.some((value) => value.key === key);
  }
  private write(change: (data: Data) => void) {
    const operation = this.writes
      .catch(() => {})
      .then(async () => {
        const next = structuredClone(this.data);
        change(next);
        await writeJson(this.path, next);
        this.data = next;
      });
    this.writes = operation;
    return operation;
  }
  setMode(mode: ApprovalMode) {
    if (!["ask", "smart", "full"].includes(mode))
      throw new Error("Choose a valid approval mode");
    return this.write((data) => {
      data.mode = mode;
    });
  }
  setLoading(
    key: string,
    id: string | readonly string[],
    mode: ToolLoadingMode | null,
  ) {
    if (mode !== null && !["off", "resident", "on-demand"].includes(mode))
      throw new Error("Choose a valid tool loading mode");
    return this.write((data) => {
      const scope = (data.scopes[key] ??= { tools: {}, owners: {} });
      for (const tool of typeof id === "string" ? [id] : new Set(id)) {
        if (mode === null) delete scope.tools[tool];
        else scope.tools[tool] = mode;
      }
    });
  }
  setOwner(key: string, owner: string, enabled: boolean | null) {
    return this.write((data) => {
      const values = (data.scopes[key] ??= { tools: {}, owners: {} }).owners;
      if (enabled === null) delete values[owner];
      else values[owner] = enabled;
    });
  }
  remember(grant: Remembered, active: () => boolean) {
    return this.write((data) => {
      if (active() && !data.remembered.some((value) => value.key === grant.key))
        data.remembered.push(grant);
    }).then(async () => {
      if (!active()) await this.revoke(grant.id);
    });
  }
  revoke(id: string) {
    return this.write((data) => {
      data.remembered = data.remembered.filter((grant) => grant.id !== id);
    });
  }
  async flush() {
    await this.writes;
  }
}
