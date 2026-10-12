import type {
  PluginPermission,
  ToolContribution,
  ToolContext,
} from "@modera/contracts";
import { AsyncLocalStorage } from "node:async_hooks";
import { ToolHookRegistry } from "./tool-hook-registry";

export interface RegisteredTool {
  readonly version?: string;
  readonly ownerPluginId: string;
  readonly contribution: ToolContribution;
}

export class ToolRegistry {
  private readonly contexts = new AsyncLocalStorage<ToolContext>();
  private readonly filters: ((
    tool: RegisteredTool,
    context?: ToolContext,
  ) => boolean)[] = [];
  currentContext() {
    return this.contexts.getStore();
  }
  withContext<T>(context: ToolContext, operation: () => T): T {
    return this.contexts.run(context, operation);
  }
  addAvailabilityFilter(
    filter: (tool: RegisteredTool, context?: ToolContext) => boolean,
  ) {
    this.filters.push(filter);
  }
  readonly hooks = new ToolHookRegistry();
  readonly #tools = new Map<string, RegisteredTool>();
  readonly #guidance = new Map<string, string>();
  readonly #disabledTools = new Set<string>();
  readonly #disabledOwners = new Set<string>();
  entries(): readonly RegisteredTool[] {
    return [...this.#tools.values()];
  }
  guidance(ownerPluginId: string): string | undefined {
    return this.#guidance.get(ownerPluginId);
  }
  registerGuidance(ownerPluginId: string, guidance: string): () => void {
    if (this.#guidance.has(ownerPluginId))
      throw new Error(`Agent guidance already registered: ${ownerPluginId}`);
    this.#guidance.set(ownerPluginId, guidance);
    return () => {
      if (this.#guidance.get(ownerPluginId) === guidance)
        this.#guidance.delete(ownerPluginId);
    };
  }
  /** Exact names win, including disabled tools. Never guess across ambiguous aliases. */
  resolveName(name: string): string | undefined {
    if (this.#tools.has(name)) return name;
    const normalized = name.replace(/-/g, "_");
    return this.#tools.has(normalized) ? normalized : undefined;
  }
  enabled(id: string, context = this.currentContext()): boolean {
    const tool = this.#tools.get(id);
    return (
      !!tool &&
      !this.#disabledTools.has(id) &&
      !this.#disabledOwners.has(tool.ownerPluginId) &&
      this.filters.every((filter) => filter(tool, context))
    );
  }
  setEnabled(id: string, enabled: boolean, owner = false): void {
    const target = owner ? this.#disabledOwners : this.#disabledTools;
    if (enabled) target.delete(id);
    else target.add(id);
  }
  get(id: string): RegisteredTool | undefined {
    return this.enabled(id) ? this.#tools.get(id) : undefined;
  }

  register(
    ownerPluginId: string,
    tool: ToolContribution,
    version?: string,
  ): () => void {
    const id = tool.definition.id;
    if (id === "tool_result_read")
      throw new Error("Tool ID is reserved by the kernel");
    if (!/^[a-zA-Z0-9_]{1,64}$/.test(id))
      throw new Error(
        "Tool IDs must contain only letters, digits and underscores (1–64 characters)",
      );
    if (this.#tools.has(id)) {
      throw new Error(`Tool contribution already registered: ${id}`);
    }

    this.#tools.set(id, {
      ownerPluginId,
      contribution: tool,
      ...(version ? { version } : {}),
    });
    return () => {
      const current = this.#tools.get(id);
      if (current?.contribution === tool) this.#tools.delete(id);
    };
  }

  listAvailable(
    grants: ReadonlySet<PluginPermission>,
  ): readonly RegisteredTool[] {
    return [...this.#tools.values()]
      .filter(
        ({ contribution }) =>
          this.enabled(contribution.definition.id) &&
          contribution.definition.requiredPermissions.every((permission) =>
            grants.has(permission),
          ),
      )
      .sort((left, right) =>
        left.contribution.definition.id.localeCompare(
          right.contribution.definition.id,
        ),
      );
  }
}
