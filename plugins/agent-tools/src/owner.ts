import { toolConversationWorkflow, toolView } from "./tool-view";
import { isDeepStrictEqual } from "node:util";
import { AsyncLocalStorage } from "node:async_hooks";
import { preferenceScopeKey } from "@yomni/contracts/preference-scope";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { rm } from "node:fs/promises";
import type {
  AgentToolExecutor,
  ApprovalMode,
  SessionId,
  ToolCall,
  ToolContext,
  ToolDefinition,
} from "@yomni/contracts";
import type {
  PluginContext,
  ServiceBinding,
  ServiceCallContext,
  ServiceCallerAuthority,
} from "@yomni/contracts/plugin";
import type {
  AgentToolsExecutionOpen,
  AgentToolsExecutionSnapshot,
  AgentToolsExecutionResult,
  AgentToolsSettings,
} from "@yomni/contracts/agent-tools";
import {
  ToolRegistry,
  ToolExecutor,
  ToolCatalogExecutor,
} from "@yomni/tool-runtime";
import { ToolPreferences } from "./preferences";
import { ToolApprovals } from "./approvals";
import { ToolProviderDirectory, contextData } from "./provider-directory";
import { ToolHookDirectory } from "./tool-hook-directory";
import { AGENT_SUPPORT_CLEANUP_CATALOG_CONTRACT } from "@yomni/contracts/agent-support";
import { ToolAuthorizations } from "./authorizations";
import { isReadOnlyToolPermission } from "@yomni/plugin-sdk/tool-provider";
import { executionSnapshot } from "./execution-snapshot";
import { SettingsDefinitions } from "./settings-definitions";
import { RunToolWaitClient } from "@yomni/plugin-sdk/run-state";
import type { PersistedToolWait, ToolWaitIntent } from "@yomni/contracts/run-state";
interface ToolScope {
  readonly sessionId: string;
  readonly key: string;
  readonly namespace: string;
  readonly authority: ServiceCallerAuthority;
  readonly controller: AbortController;
  readonly registry: ToolRegistry;
  readonly directory: ToolProviderDirectory;
  readonly hooks: ToolHookDirectory;
  readonly executor: ToolExecutor;
  readonly catalog: ToolCatalogExecutor;
  readonly ready: Promise<void>;
}
interface Execution {
  readonly id: string;
  readonly authority: ServiceCallerAuthority;
  readonly ownerSignal: AbortSignal;
  readonly context: ToolContext;
  readonly scopeKey: string;
  readonly scope: ToolScope;
  readonly allowed: ReadonlySet<string> | undefined;
  readonly controller: AbortController;
  readonly detach: () => void;
  readonly officeRun?: boolean;
  readonly fixedApprovalMode?: ApprovalMode;
  readonly resumeToolWait?: PersistedToolWait;
  snapshot?: AgentToolsExecutionSnapshot;
}
function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Provide tool operation arguments");
  return input as Record<string, unknown>;
}
export function authority(context: ServiceCallContext) {
  const value = context.callerAuthority;
  if (
    !value ||
    value.pluginId !== context.caller ||
    value.signal.aborted ||
    !value.available()
  )
    throw new Error(
      "Tool execution requires an active declared plugin consumer",
    );
  return value;
}
function text(value: unknown, name: string) {
  if (typeof value !== "string" || !value) throw new Error(`Provide ${name}`);
  return value;
}
function scopeKey(input: unknown) {
  if (input === undefined) return "";
  if (typeof input !== "string")
    throw new Error("Provide an opaque tool preference scope key");
  return input;
}
function toolContext(
  input: unknown,
  context: ServiceCallContext,
): Omit<ToolContext, "signal"> {
  const data = record(input);
  if (
    Object.keys(data).some(
      (key) =>
        ![
          "sessionId",
          "runId",
          "projectId",
          "workspacePath",
          "toolVersions",
          "userMessage",
          "toolCallId",
        ].includes(key),
    ) ||
    typeof data.sessionId !== "string" ||
    typeof data.runId !== "string" ||
    data.projectId !== context.projectId ||
    data.sessionId !== (context.sessionId ?? "") ||
    (data.workspacePath !== undefined && typeof data.workspacePath !== "string")
  )
    throw new Error("Tool scope does not match the service caller");
  return structuredClone(data) as unknown as Omit<ToolContext, "signal">;
}
/** Business scope partitions live here; plugin activation and service identity stay project-independent. */
export class AgentToolsOwner {
  private readonly deletedSessions = new Set<string>();
  private readonly resultWrites = new Map<string, Set<Promise<void>>>();
  private readonly activation = AsyncLocalStorage.snapshot();
  private readonly current = new AsyncLocalStorage<Execution>();
  private readonly executions = new Map<string, Execution>();
  private readonly scopes = new Map<AbortSignal, Map<string, ToolScope>>();
  private readonly settingsDefinitions = new SettingsDefinitions();
  private readonly closing = new Set<Promise<void>>();
  private readonly closingErrors: unknown[] = [];
  readonly preferences: ToolPreferences;
  readonly approvals: ToolApprovals;
  readonly authorizations: ToolAuthorizations;
  private readonly listeners = new Set<(revision: number) => void>();
  private revision = 0;
  private closed = false;
  private pendingCleanup = new Set<string>();
  private cleanupRead: Promise<void> | undefined;
  private cleanupProviders: readonly ServiceBinding[] = [];
  private cleanupCatalogRevision: number | undefined;
  private cleanupCatalogRead = false;
  constructor(
    private readonly host: PluginContext,
    private readonly path: string,
  ) {
    this.authorizations = new ToolAuthorizations(
      host,
      (definition, context) => {
        const execution = this.current.getStore();
        if (
          !execution ||
          !execution.authority.available() ||
          execution.context.signal.aborted ||
          context.projectId !== execution.context.projectId ||
          context.sessionId !== execution.context.sessionId ||
          context.runId !== execution.context.runId ||
          context.workspacePath !== execution.context.workspacePath ||
          (execution.allowed && !execution.allowed.has(definition.id)) ||
          !definition.requiredPermissions.every(
            (permission) =>
              (!execution.authority.permissionBudget ||
                execution.authority.permissionBudget.includes(permission)) &&
              (!execution.authority.readOnly ||
                isReadOnlyToolPermission(host, permission)),
          )
        )
          throw new Error(
            "Tool execution is outside this run's role or operation restrictions",
          );
        return {
          signal: execution.context.signal,
          readOnly: execution.authority.readOnly === true,
        };
      },
    );
    this.preferences = new ToolPreferences(join(path, "tools.json"));
    this.approvals = new ToolApprovals(
      this.preferences,
      () => this.current.getStore()?.scope.registry,
      () => this.current.getStore()?.scopeKey ?? "",
      () => this.current.getStore()?.authority.pluginId ?? "",
      () => this.changed(),
      (permission) => isReadOnlyToolPermission(host, permission),
      (owner, definition) => {
        const row = host.catalog?.list(owner)[0];
        return !!row?.trustedBundled && row.enabled && row.available &&
          !!row.manifest.tools?.some(tool => isDeepStrictEqual(tool, definition));
      },
    );
  }
  async initialize() {
    await this.preferences.initialize();
  }
  changed() {
    if (this.closed) return;
    this.revision += 1;
    for (const listener of this.listeners) listener(this.revision);
  }
  subscribe(listener: (revision: number) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private refreshQuarantine(signal: AbortSignal): Promise<void> {
    if (this.cleanupRead) return this.cleanupRead;
    const work = this.activation(async () => {
      const catalog = this.host.catalog!;
      const revision = catalog.revision;
      if (
        !this.cleanupCatalogRead ||
        revision === undefined ||
        revision !== this.cleanupCatalogRevision
      ) {
        this.cleanupProviders = catalog
          .list()
          .flatMap((row) =>
            Object.entries(row.manifest.provides ?? {}).flatMap(
              ([service, offer]) =>
                offer.contract ===
                  AGENT_SUPPORT_CLEANUP_CATALOG_CONTRACT.contract &&
                offer.apiVersion === 1 &&
                (offer.transport ?? "clone") === "clone"
                  ? [{ provider: row.manifest.id, service }]
                  : [],
            ),
          );
        this.cleanupCatalogRevision = revision;
        this.cleanupCatalogRead = true;
      }
      const providers = this.cleanupProviders.filter(({ provider }) => {
        const row = catalog.list(provider)[0];
        return row?.enabled && (row.available || row.demandable);
      });
      // Optional absence/ambiguity keeps the last confirmed projection, never clears quarantine by guessing.
      if (providers.length !== 1) return;
      const handle = await this.host.selectService!(
        "cleanupCatalog",
        providers[0]!,
        { signal: this.host.signal },
      );
      const owners = await handle.call("pendingOwners", {}, { signal });
      signal.throwIfAborted();
      if (
        !Array.isArray(owners) ||
        owners.some((owner) => typeof owner !== "string")
      )
        throw new Error(
          "Cleanup provider returned invalid quarantine metadata",
        );
      const next = new Set<string>(owners);
      if (
        next.size === this.pendingCleanup.size &&
        [...next].every((owner) => this.pendingCleanup.has(owner))
      )
        return;
      this.pendingCleanup = next;
      for (const scopes of this.scopes.values())
        for (const scope of scopes.values()) {
          scope.directory.refresh();
          scope.hooks.refresh();
        }
      this.changed();
    });
    this.cleanupRead = work;
    void work
      .finally(() => {
        if (this.cleanupRead === work) this.cleanupRead = undefined;
      })
      .catch(() => {});
    return work;
  }
  private createScope(
    key: string,
    namespace: string,
    caller: ServiceCallerAuthority,
    ownerSignal: AbortSignal,
    data: Omit<ToolContext, "signal">,
  ): ToolScope {
    const controller = new AbortController();
    const signal = AbortSignal.any([
      this.host.signal,
      ownerSignal,
      controller.signal,
    ]);
    const registry = new ToolRegistry();
    const directory = new ToolProviderDirectory(
      this.host,
      registry,
      this.authorizations,
      () => this.changed(),
      data,
      signal,
      (owner) => this.pendingCleanup.has(owner),
    );
    const hooks = new ToolHookDirectory(this.host, registry, signal, (owner) =>
      this.pendingCleanup.has(owner),
    );
    let scope!: ToolScope;
    registry.loadingMode = (id) => {
      const definition = registry.get(id)?.contribution.definition;
      const mode = definition
        ? this.preferences.loading(id, definition, namespace, data)
        : "on-demand";
      return mode === "off" ? "on-demand" : mode;
    };
    registry.addAvailabilityFilter((tool, context) => {
      const execution = this.current.getStore();
      const active = execution?.scope === scope ? execution : undefined;
      return (
        !signal.aborted &&
        caller.available() &&
        (!active ||
          (!active.context.signal.aborted &&
            active.authority.available() &&
            (!active.allowed ||
              active.allowed.has(tool.contribution.definition.id)) &&
            tool.contribution.definition.requiredPermissions.every(
              (permission) =>
                (!active.authority.permissionBudget ||
                  active.authority.permissionBudget.includes(permission)) &&
                (!active.authority.readOnly ||
                  isReadOnlyToolPermission(this.host, permission)),
            ))) &&
        this.preferences.ownerEnabled(
          tool.ownerPluginId,
          namespace,
          context ?? data,
        ) &&
        this.preferences.loading(
          tool.contribution.definition.id,
          tool.contribution.definition,
          namespace,
          context ?? data,
        ) !== "off" &&
        this.preferences.enabled(
          tool.contribution.definition.id,
          context ?? data,
        )
      );
    });
    const executor = new ToolExecutor(
      registry,
      async (call, context, approvalVersion, restartSafeApproval) => {
        const registered = registry.get(call.name);
        const source = directory.signal(registered?.contribution);
        const recovery = this.current.getStore()?.resumeToolWait;
        const fixedMode = this.current.getStore()?.fixedApprovalMode;
        const reopening = recovery?.callId === call.id;
        const bound = source
          ? { ...context, signal: AbortSignal.any([context.signal, source]) }
          : context;
        const park = restartSafeApproval && registered
          ? () => this.parkApproval(
              call, bound, registered.ownerPluginId, registered.version,
              restartSafeApproval, approvalVersion,
            )
          : undefined;
        const allowed = await this.approvals.request(
          call,
          bound,
          {
            ...(approvalVersion === undefined ? {} : { approvalVersion }),
            ...(this.current.getStore()?.officeRun ? { officeRun: true } : {}),
            ...(fixedMode ? { fixedMode } : {}),
            ...(reopening ? { reopening } : {}),
            ...(park ? { park } : {}),
          },
        );
        await this.refreshQuarantine(context.signal);
        if (source?.aborted) {
          context.signal.throwIfAborted();
          throw new Error(
            "TOOL_CHANGED: read the current tool definition and retry",
          );
        }
        return allowed;
      },
      (definition) =>
        definition.requiredPermissions.every((permission) => {
          const execution = this.current.getStore();
          return (
            !execution ||
            ((!execution.authority.permissionBudget ||
              execution.authority.permissionBudget.includes(permission)) &&
              (!execution.authority.readOnly ||
                isReadOnlyToolPermission(this.host, permission)))
          );
        }),
      (source, input, context) =>
        directory.verifyResult(source, input, context),
      {
        path: join(
          this.sessionResults(data.sessionId),
          createHash("sha256")
            .update(
              JSON.stringify([
                caller.pluginId,
                caller.manifest.version,
                this.host.catalog?.list(caller.pluginId)[0]?.generation,
                key,
              ]),
            )
            .digest("hex"),
        ),
        revision: (source) => directory.resultRevision(source),
        write: (operation) =>
          this.writeSessionResult(data.sessionId, operation),
      },
      (source) => {
        const provider = this.host.catalog?.list(source.ownerPluginId)[0];
        return Boolean(provider?.available && ["yomni.fs.read", "yomni.fs.write"].every(
          permission => provider.grantedPermissions.includes(permission) &&
            (!caller.permissionBudget || caller.permissionBudget.includes(permission)),
        ) && !caller.readOnly);
      },
    );
    scope = {
      sessionId: data.sessionId,
      key,
      namespace,
      authority: caller,
      controller,
      registry,
      directory,
      hooks,
      executor,
      catalog: new ToolCatalogExecutor(executor),
      ready: Promise.all([
        directory.initialize(),
        hooks.initialize(),
        executor.loadResultReferences(),
      ]).then(() => {}),
    };
    return scope;
  }
  private sessionResults(sessionId: string) {
    return join(
      this.path,
      "retained-results",
      createHash("sha256").update(sessionId).digest("hex"),
    );
  }
  private async writeSessionResult(
    sessionId: string,
    operation: () => Promise<void>,
  ) {
    if (this.deletedSessions.has(sessionId))
      throw new Error("This conversation has been deleted");
    const pending =
      this.resultWrites.get(sessionId) ?? new Set<Promise<void>>();
    this.resultWrites.set(sessionId, pending);
    const write = operation();
    pending.add(write);
    try {
      await write;
    } finally {
      pending.delete(write);
      if (!pending.size) this.resultWrites.delete(sessionId);
    }
  }
  async deleteSessionResults(sessionId: string) {
    this.deletedSessions.add(sessionId);
    const writes = [...(this.resultWrites.get(sessionId) ?? [])];
    for (const scopes of this.scopes.values())
      for (const [key, scope] of scopes)
        if (scope.sessionId === sessionId) {
          this.closeScope(scope);
          scopes.delete(key);
        }
    const directory = resolve(this.sessionResults(sessionId));
    if (dirname(directory) !== resolve(this.path, "retained-results"))
      throw new Error("Invalid session tool result directory");
    await Promise.allSettled(writes);
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
  private async scope(
    caller: ServiceCallerAuthority,
    data: Omit<ToolContext, "signal">,
    namespace: string,
    ownerSignal: AbortSignal,
  ): Promise<ToolScope> {
    if (this.closed) throw new Error("Agent tools are closing");
    if (this.deletedSessions.has(data.sessionId))
      throw new Error("This conversation has been deleted");
    let scopes = this.scopes.get(ownerSignal);
    if (!scopes) {
      scopes = new Map();
      this.scopes.set(ownerSignal, scopes);
      ownerSignal.addEventListener(
        "abort",
        () => {
          const owned = this.scopes.get(ownerSignal);
          this.scopes.delete(ownerSignal);
          for (const scope of owned?.values() ?? []) this.closeScope(scope);
        },
        { once: true },
      );
    }
    const key = JSON.stringify([
      data.projectId ?? null,
      data.sessionId,
      data.workspacePath ?? null,
      namespace,
    ]);
    let scope = scopes.get(key);
    if (scope && !scope.authority.available()) {
      this.closeScope(scope);
      scopes.delete(key);
      scope = undefined;
    }
    if (!scope) {
      scope = this.createScope(key, namespace, caller, ownerSignal, data);
      scopes.set(key, scope);
    }
    await scope.ready;
    await this.refreshQuarantine(caller.signal);
    caller.signal.throwIfAborted();
    this.host.signal.throwIfAborted();
    scope.directory.setContext(data);
    return scope;
  }
  private closeScope(scope: ToolScope) {
    if (scope.controller.signal.aborted) return;
    scope.controller.abort();
    const closing = Promise.all([
      scope.directory.close(),
      scope.hooks.close(),
    ]).then(() => {});
    this.closing.add(closing);
    void closing.catch((error) => this.closingErrors.push(error));
    void closing.finally(() => this.closing.delete(closing)).catch(() => {});
  }
  async settings(
    input: unknown,
    context: ServiceCallContext,
  ): Promise<AgentToolsSettings> {
    const value = record(input),
      callerScopeKey = scopeKey(value.scopeKey),
      caller = authority(context);
    const target =
      value.scope === undefined
        ? {
            ...(context.projectId ? { projectId: context.projectId } : {}),
            ...(context.sessionId ? { sessionId: context.sessionId } : {}),
          }
        : record(value.scope);
    if (
      Object.keys(target).some(
        (key) => !["projectId", "sessionId"].includes(key),
      ) ||
      [target.projectId, target.sessionId].some(
        (value) => value !== undefined && typeof value !== "string",
      )
    )
      throw new Error("Choose a valid tool preference scope");
    const data = {
      ...(target.projectId ? { projectId: target.projectId as string } : {}),
      sessionId: typeof target.sessionId === "string" ? target.sessionId : "",
      runId: "",
    };
    const key =
      value.scopeKey === undefined ? preferenceScopeKey(data) : callerScopeKey;
    const scope = await this.scope(caller, data, key, context.ownerSignal!);
    await scope.directory.discover(context.signal);
    const preferences = this.preferences.projection(key, data);
    const disabledOwners = new Set<string>();
    const disabledTools: string[] = [];
    let residentCount = 0;
    const tools = scope.registry.entries().map((tool) => {
      const definition = tool.contribution.definition;
      const state = preferences.tool(definition);
      const ownerEnabled = preferences.ownerEnabled(tool.ownerPluginId);
      const enabled =
        state.loadingMode !== "off" && ownerEnabled && state.scopeEnabled;
      if (!ownerEnabled) disabledOwners.add(tool.ownerPluginId);
      if (state.loadingMode === "off" || !state.scopeEnabled)
        disabledTools.push(definition.id);
      if (enabled && state.loadingMode === "resident") residentCount++;
      return {
        ...state,
        owner: tool.ownerPluginId,
        enabled,
        definition: this.settingsDefinitions.get(definition),
      };
    });
    return {
      scopeKey: key,
      issues: scope.directory.issues(),
      disabledOwners: [...disabledOwners],
      disabledTools,
      tools,
      residentCount,
    };
  }
  view(input: unknown, context: ServiceCallContext) {
    authority(context);
    return this.activation(() =>
      toolView(
        this.host,
        input as import("@yomni/contracts/agent-tools").AgentToolViewInput,
        context,
        (projectId) => {
          const { projectId: _project, ...bound } = context;
          return this.presentation(input, {
            ...bound,
            ...(projectId ? { projectId } : {}),
          });
        },
        () => this.approvals.snapshot(),
        async (name, projectId) => {
          const settings = await this.settings({ scope: {
            sessionId: context.sessionId,
            ...(projectId ? { projectId } : {}),
          } }, context);
          return settings.tools.some(({ definition }) => definition.id === name) ||
            (this.host.catalog?.list().some(({ manifest }) =>
              manifest.tools?.some(({ id }) => id === name),
            ) ?? false);
        },
      ),
    );
  }
  presentation(
    input: unknown,
    context: ServiceCallContext,
  ): import("@yomni/contracts/agent-tools").AgentToolsPresentation {
    authority(context);
    const value = record(input);
    const sessionId = text(value.sessionId, "a conversation");
    const callId = text(value.callId, "a tool call");
    if (context.sessionId !== sessionId)
      throw new Error("Tool presentation scope mismatch");
    for (const execution of this.executions.values()) {
      if (
        execution.context.sessionId !== sessionId ||
        execution.context.projectId !== context.projectId ||
        execution.context.signal.aborted
      )
        continue;
      const executor = execution.scope.executor;
      const active = executor.activeCall(sessionId, callId);
      const completed = executor.completedCall(sessionId, callId);
      const preview = executor.previewCall(sessionId, callId);
      if (active || completed || preview) {
        const provider =
          completed?.toolProvenance?.owner ??
          execution.scope.registry.get(
            (active ?? preview ?? completed!.call).name,
          )?.ownerPluginId;
        return structuredClone({
          ...(provider ? { provider } : {}),
          ...(active ? { active } : {}),
          ...(completed
            ? {
                completed: { call: completed.call, content: completed.content },
              }
            : {}),
          ...(preview ? { preview } : {}),
        });
      }
    }
    return {};
  }
  async setLoading(input: unknown, context: ServiceCallContext) {
    const value = record(input),
      ids = Array.isArray(value.tools)
        ? [...new Set(value.tools.map((id) => text(id, "a tool ID")))]
        : [text(value.tool, "a tool ID")],
      settings = await this.settings({ scopeKey: value.scopeKey }, context);
    if (
      !ids.length ||
      ids.some(
        (id) => !settings.tools.some((entry) => entry.definition.id === id),
      )
    )
      throw new Error("Choose installed tools");
    await this.preferences.setLoading(
      settings.scopeKey,
      ids,
      value.mode as Parameters<ToolPreferences["setLoading"]>[2],
    );
    this.changed();
  }
  async setOwner(input: unknown, context: ServiceCallContext) {
    const value = record(input);
    if (value.enabled !== null && typeof value.enabled !== "boolean")
      throw new Error("Choose whether the tool provider is enabled");
    const id = text(value.owner, "a tool provider"),
      settings = await this.settings({ scopeKey: value.scopeKey }, context);
    if (!settings.tools.some((entry) => entry.owner === id))
      throw new Error("Choose an installed tool provider");
    await this.preferences.setOwner(settings.scopeKey, id, value.enabled);
    this.changed();
  }
  async setToolsEnabled(input: unknown) {
    const value = record(input),
      target = record(value.scope ?? {});
    if (
      !Array.isArray(value.tools) ||
      !value.tools.every((id) => typeof id === "string" && id.length) ||
      (value.enabled !== null && typeof value.enabled !== "boolean") ||
      Object.keys(target).some(
        (key) => !["projectId", "sessionId"].includes(key),
      ) ||
      [target.projectId, target.sessionId].some(
        (value) => value !== undefined && typeof value !== "string",
      )
    )
      throw new Error("Choose tools and a valid preference scope");
    await this.preferences.setEnabled(
      value.tools as string[],
      value.enabled as boolean | null,
      target,
    );
    this.changed();
  }
  async open(
    input: unknown,
    context: ServiceCallContext,
  ): Promise<AgentToolsExecutionSnapshot> {
    const value = record(input) as unknown as AgentToolsExecutionOpen,
      caller = authority(context),
      data = toolContext(value.context, context);
    text(data.runId, "the active run");
    const resume = value.resumeToolWait;
    if (resume !== undefined && (
      !resume || resume.sessionId !== data.sessionId || resume.runId !== data.runId ||
      resume.projectId !== data.projectId || resume.workspacePath !== data.workspacePath ||
      resume.decision || !resume.callId || !resume.toolOwner ||
      !["question", "approval"].includes(resume.kind)
    ))
      throw new Error("The pending tool action does not belong to this run");
    if (!(value.lifetime instanceof AbortSignal))
      throw new Error("Tool execution needs its original lifetime");
    if (
      value.allowedToolIds !== undefined &&
      (!Array.isArray(value.allowedToolIds) ||
        !value.allowedToolIds.every((id) => typeof id === "string"))
    )
      throw new Error("Provide allowed tool IDs");
    const restrictions = value.restrictions;
    if (
      restrictions !== undefined &&
      (!restrictions ||
        typeof restrictions !== "object" ||
        Array.isArray(restrictions) ||
        Object.keys(restrictions).some(
          (key) => !["permissionBudget", "readOnly"].includes(key),
        ) ||
        (restrictions.readOnly !== undefined &&
          typeof restrictions.readOnly !== "boolean") ||
        (restrictions.permissionBudget !== undefined &&
          (!Array.isArray(restrictions.permissionBudget) ||
            !restrictions.permissionBudget.every(
              (permission) => typeof permission === "string",
            ))))
    )
      throw new Error("Provide tool execution restrictions");
    const budget = restrictions?.permissionBudget
      ? [...new Set(restrictions.permissionBudget)].filter(
          (permission) =>
            restrictions.permissionBudget!.includes(permission) &&
            (!caller.permissionBudget ||
              caller.permissionBudget.includes(permission)),
        )
      : caller.permissionBudget;
    const restricted = Object.freeze({
      ...caller,
      ...(budget ? { permissionBudget: Object.freeze([...budget]) } : {}),
      ...(caller.readOnly || restrictions?.readOnly ? { readOnly: true } : {}),
    });
    const namespace =
        value.scopeKey === undefined
          ? preferenceScopeKey(data)
          : scopeKey(value.scopeKey),
      scope = await this.scope(caller, data, namespace, context.ownerSignal!);
    await scope.directory.discover(context.signal);
    const active = await this.activeConversation(context, data.runId);
    const fixedApprovalMode = active?.run?.launchApproval?.mode;
    const root = active?.workspaceBinding?.path ?? active?.run?.recoverableInvocation?.workspacePath;
    const officeRun = active?.workMode === "office" &&
      !!root && root === data.workspacePath && !active.scheduledSource &&
      !active.delegationSource && !restricted.readOnly && !restrictions?.permissionBudget && !resume;
    authority(context);
    const controller = new AbortController(),
      signal = AbortSignal.any([
        this.host.signal,
        caller.signal,
        scope.controller.signal,
        value.lifetime,
        controller.signal,
      ]);
    signal.throwIfAborted();
    const id = randomUUID();
    const cancel = () => {
      const execution = this.executions.get(id);
      if (execution) this.release(execution);
    };
    const execution: Execution = {
      id,
      authority: restricted,
      ownerSignal: context.ownerSignal!,
      context: { ...data, signal },
      scopeKey: scopeKey(value.scopeKey),
      scope,
      allowed: value.allowedToolIds ? new Set(value.allowedToolIds) : undefined,
      controller,
      detach: () => signal.removeEventListener("abort", cancel),
      ...(officeRun ? { officeRun } : {}),
      ...(fixedApprovalMode ? { fixedApprovalMode } : {}),
      ...(resume ? { resumeToolWait: structuredClone(resume) } : {}),
    };
    this.executions.set(id, execution);
    signal.addEventListener("abort", cancel, { once: true });
    if (!caller.available() || signal.aborted) {
      this.release(execution);
      throw new Error("Tool execution was cancelled while opening");
    }
    return this.snapshot(execution);
  }
  private execution(id: unknown, context: ServiceCallContext) {
    const caller = authority(context),
      execution = this.executions.get(text(id, "the tool execution"));
    if (
      !execution ||
      execution.authority.pluginId !== caller.pluginId ||
      execution.ownerSignal !== context.ownerSignal ||
      execution.context.projectId !== context.projectId ||
      execution.context.sessionId !== (context.sessionId ?? "")
    )
      throw new Error(
        "Tool execution is unavailable; open a new execution for this run",
      );
    execution.context.signal.throwIfAborted();
    return execution;
  }
  private run<T>(
    execution: Execution,
    operation: (executor: AgentToolExecutor, context: ToolContext) => T,
  ): T {
    return this.host.withCallPolicy!(
      {
        ...(execution.authority.permissionBudget
          ? { permissionBudget: execution.authority.permissionBudget }
          : {}),
        ...(execution.authority.readOnly ? { readOnly: true } : {}),
      },
      () =>
        this.current.run(execution, () =>
          execution.scope.registry.withContext(execution.context, () =>
            operation(execution.scope.catalog, execution.context),
          ),
        ),
    );
  }
  private snapshot(execution: Execution): AgentToolsExecutionSnapshot {
    execution.scope.directory.refresh();
    const current = this.run(execution, (executor, context) => ({
      id: execution.id,
      definitions: executor.definitions(context),
      catalog: executor.catalog?.(context) ?? executor.definitions(context),
      owners: Object.fromEntries(
        execution.scope.registry
          .entries()
          .filter((entry) =>
            execution.scope.registry.enabled(
              entry.contribution.definition.id,
              context,
            ),
          )
          .map((entry) => [
            entry.contribution.definition.id,
            entry.ownerPluginId,
          ]),
      ),
    }));
    return (execution.snapshot = executionSnapshot(
      execution.snapshot,
      current,
    ));
  }
  async runApprovalMode(
    context: ServiceCallContext,
    runId: string,
    profileId?: string,
  ): Promise<ApprovalMode | undefined> {
    const approval = (await this.activeConversation(context, runId))?.run?.launchApproval;
    if (approval && (!profileId || approval.profileId === profileId)) return approval.mode;
  }

  private async activeConversation(context: ServiceCallContext, runId: string) {
    if (!context.sessionId || !runId) return;
    const projectId = context.projectId || undefined;
    const workflow = await toolConversationWorkflow(this.host, {
      ...(projectId ? { projectId } : {}),
      sessionId: context.sessionId,
      signal: context.signal,
    });
    const conversation = await workflow?.get(context.sessionId as SessionId);
    const run = conversation?.run;
    if (
      conversation?.projectId === projectId &&
      run?.runId === runId &&
      (run.status === "starting" || run.status === "running" || run.status === "pause-requested")
    ) return conversation;
  }

  async requestApproval(input: unknown, context: ServiceCallContext) {
    const value = record(input),
      caller = authority(context),
      data = toolContext(value.context, context),
      call = structuredClone(record(value.call)) as unknown as ToolCall;
    if (caller.readOnly)
      throw new Error(
        "A read-only invocation cannot request an external action",
      );
    text(call.id, "the action ID");
    text(call.name, "the action name");
    if (value.title !== undefined && typeof value.title !== "string")
      throw new Error("Provide an action title");
    const fixedMode = typeof value.profileId === "string" && value.profileId
      ? await this.runApprovalMode(context, data.runId, value.profileId)
      : undefined;
    // External actions do not load tool providers; their pending request is the entire operation lifetime.
    return this.approvals.request(
      call,
      {
        ...data,
        signal: AbortSignal.any([
          this.host.signal,
          caller.signal,
          context.signal,
        ]),
      },
      {
        external: true,
        ...(fixedMode ? { fixedMode } : {}),
        ...(typeof value.title === "string" ? { title: value.title } : {}),
        scopeKey: scopeKey(value.scopeKey),
        consumer: caller.pluginId,
      },
    );
  }
  private async parkApproval(
    call: ToolCall,
    context: ToolContext,
    toolOwner: string,
    version: string | undefined,
    proposal: string,
    approvalVersion: string | undefined,
  ) {
    const binding = this.host.services?.runToolWait;
    if (!binding || !/^[a-f0-9]{64}$/.test(proposal)) return undefined;
    const client = new RunToolWaitClient(binding);
    const scope = {
      signal: context.signal,
      sessionId: context.sessionId,
      ...(context.projectId ? { projectId: context.projectId } : {}),
    };
    const intent: ToolWaitIntent = {
      kind: "approval",
      sessionId: context.sessionId,
      runId: context.runId,
      callId: call.id,
      tool: call.name,
      toolOwner,
      fingerprint: createHash("sha256")
        .update(JSON.stringify([toolOwner, version, proposal, approvalVersion]))
        .digest("hex"),
      ...(context.workspacePath ? { workspacePath: context.workspacePath } : {}),
    };
    const wait = await client.park(intent, scope);
    if (!wait) return undefined;
    return {
      id: createHash("sha256")
        .update(JSON.stringify([wait.sessionId, wait.runId, wait.callId, wait.fingerprint]))
        .digest("hex"),
      decide: async (allow: boolean) => {
        if (!await client.decide(wait, { type: allow ? "allow" : "deny" }, scope))
          throw new Error("Approval is no longer pending in this run");
      },
    };
  }
  async execute(
    input: unknown,
    context: ServiceCallContext,
    progress?: (message: string) => Promise<void>,
  ): Promise<AgentToolsExecutionResult> {
    const value = record(input),
      execution = this.execution(value.id, context);
    execution.scope.directory.refresh();
    await this.refreshQuarantine(context.signal);
    await execution.scope.hooks.ensure({
      ...execution.context,
      signal: AbortSignal.any([execution.context.signal, context.signal]),
    });
    const call = structuredClone(record(value.call)) as unknown as ToolCall;
    text(call.id, "the tool call ID");
    text(call.name, "the tool name");
    const reopening = execution.resumeToolWait;
    if (reopening?.callId === call.id) {
      const provider = execution.scope.registry.get(call.name);
      if (
        !this.host.services?.runToolWait ||
        reopening.tool !== call.name ||
        reopening.toolOwner !== provider?.ownerPluginId ||
        (reopening.kind === "question") !== (provider.contribution.definition.executionKind === "interaction")
      )
        throw new Error("The tool provider changed before the action could be resumed");
    }
    for (const key of ["maxResultBytes", "maxResultTokens"] as const)
      if (
        value[key] !== undefined &&
        (typeof value[key] !== "number" ||
          !Number.isSafeInteger(value[key]) ||
          value[key] < 1)
      )
        throw new Error("Provide a positive tool result budget");
    const signal = AbortSignal.any([execution.context.signal, context.signal]);
    return this.run(execution, async (executor) => {
      const bound = {
        ...execution.context,
        signal,
        ...(progress ? { reportProgress: progress } : {}),
      };
      const content = await executor.execute(
        call,
        bound,
        value.maxResultBytes as number | undefined,
        value.maxResultTokens as number | undefined,
      );
      signal.throwIfAborted();
      authority(context);
      const completed = executor.completedCall(bound.sessionId, call.id);
      return {
        ...this.snapshot(execution),
        content,
        ...(completed
          ? {
              completed: {
                ...(completed.toolProvenance
                  ? {
                      toolProvenance: structuredClone(completed.toolProvenance),
                    }
                  : {}),
                ...(completed.attachments ? { attachments: structuredClone(completed.attachments) } : {}),
                ...(completed.images
                  ? { images: structuredClone(completed.images) }
                  : {}),
              },
            }
          : {}),
      };
    });
  }
  async preview(input: unknown, context: ServiceCallContext) {
    const value = record(input),
      execution = this.execution(value.id, context),
      call = record(value.call);
    if (
      typeof call.id !== "string" ||
      typeof call.name !== "string" ||
      typeof call.delta !== "string" ||
      (call.reset !== undefined && typeof call.reset !== "boolean")
    )
      throw new Error("Provide tool input preview data");
    const bound = {
      ...execution.context,
      signal: AbortSignal.any([execution.context.signal, context.signal]),
    };
    return this.run(execution, async (executor) => {
      const name = execution.scope.registry.resolveName(call.name as string);
      if (!name) return;
      await execution.scope.registry.resolve(name, bound);
      return executor.observeToolInput?.(
        call as unknown as Parameters<
          NonNullable<AgentToolExecutor["observeToolInput"]>
        >[0],
        bound,
      );
    });
  }

  private release(execution: Execution) {
    if (this.executions.get(execution.id) !== execution) return;
    this.executions.delete(execution.id);
    execution.detach();
    execution.controller.abort();
  }
  closeExecution(id: unknown, context: ServiceCallContext) {
    const caller = authority(context),
      execution = this.executions.get(text(id, "the tool execution"));
    if (!execution) return;
    if (
      execution.authority.pluginId !== caller.pluginId ||
      execution.ownerSignal !== context.ownerSignal
    )
      throw new Error("Tool execution belongs to another caller activation");
    this.release(execution);
  }
  async flush() {
    await this.preferences.flush();
    while (this.closing.size) await Promise.allSettled([...this.closing]);
    if (this.closingErrors.length)
      throw new AggregateError(
        this.closingErrors,
        "Tool scope resources did not close cleanly",
      );
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.authorizations.clear();
    for (const execution of [...this.executions.values()])
      this.release(execution);
    this.approvals.close();
    for (const scopes of this.scopes.values())
      for (const scope of scopes.values()) this.closeScope(scope);
    this.scopes.clear();
    await this.flush();
    this.listeners.clear();
  }
}
