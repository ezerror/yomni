import type {
  PluginPermission,
  ToolContribution,
  ToolContext,
  ToolDefinition,
} from "@yomni/contracts";
import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import { ToolHookRegistry } from "./tool-hook-registry";

export interface RegisteredTool {
  readonly version?: string;
  readonly ownerPluginId: string;
  readonly contribution: ToolContribution;
  /** Present only while the manifest declaration is waiting for its implementation. */
  readonly activate?: (context: ToolContext) => Promise<void>;
  readonly declaration?: ToolDeclaration;
}

interface ToolDeclaration {
  readonly ownerPluginId: string;
  readonly definition: ToolDefinition;
  readonly version?: string;
  readonly available: (context?: ToolContext) => boolean;
  readonly activate: (context: ToolContext) => Promise<void>;
  disposed: boolean;
}

export class ToolRegistry {
  loadingMode: (id: string, context?: ToolContext) => "resident" | "on-demand" =
    () => "on-demand";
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
  readonly #disabledTools = new Set<string>();
  readonly #disabledOwners = new Set<string>();
  entries(): readonly RegisteredTool[] {
    return [...this.#tools.values()].filter(
      (tool) =>
        !tool.activate || tool.declaration?.available(this.currentContext()),
    );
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
      (!tool.declaration || tool.declaration.available(context)) &&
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

  /** Reserve the same catalog entry without importing executable plugin code. */
  declare(
    ownerPluginId: string,
    definition: ToolDefinition,
    version: string,
    activation: Pick<ToolDeclaration, "available" | "activate">,
  ): () => void {
    this.validateName(definition.id);
    if (this.#tools.has(definition.id))
      throw new Error(`Tool contribution already registered: ${definition.id}`);
    const declaration: ToolDeclaration = {
      ownerPluginId,
      definition: structuredClone(definition),
      version,
      ...activation,
      disposed: false,
    };
    this.#tools.set(definition.id, this.metadataEntry(declaration));
    return () => {
      declaration.disposed = true;
      if (this.#tools.get(definition.id)?.declaration === declaration)
        this.#tools.delete(definition.id);
    };
  }

  private metadataEntry(declaration: ToolDeclaration): RegisteredTool {
    return {
      ownerPluginId: declaration.ownerPluginId,
      ...(declaration.version ? { version: declaration.version } : {}),
      declaration,
      activate: declaration.activate,
      contribution: {
        definition: declaration.definition,
        ...(declaration.definition.workspaceEffects === "input"
          ? { hasWorkspaceEffects: () => true }
          : {}),
        execute: async () => {
          throw new Error("TOOL_IMPLEMENTATION_NOT_ACTIVE");
        },
      },
    };
  }

  /** Admission and schema checks happen before this demand; execution uses only the admitted implementation. */
  async resolve(
    id: string,
    context: ToolContext,
  ): Promise<RegisteredTool | undefined> {
    return this.withContext(context, async () => {
      const selected = this.get(id);
      if (!selected?.activate) return selected;
      await selected.activate(context);
      context.signal.throwIfAborted();
      const current = this.get(id);
      if (
        !current ||
        current.activate ||
        current.declaration !== selected.declaration
      )
        throw new Error("TOOL_CHANGED: retry with current tools");
      return current;
    });
  }

  private validateName(id: string): void {
    if (["tool_result_read", "yomni_tool_search", "yomni_tool_call"].includes(id))
      throw new Error("Tool ID is reserved by the kernel");
    if (!/^[a-zA-Z0-9_]{1,64}$/.test(id))
      throw new Error(
        "Tool IDs must contain only letters, digits and underscores (1–64 characters)",
      );
  }

  register(
    ownerPluginId: string,
    tool: ToolContribution,
    version?: string,
  ): () => void {
    if (
      (tool.definition.workspaceEffects === "input") !==
      (typeof tool.hasWorkspaceEffects === "function")
    )
      throw new Error("Input workspace effects require a declared evaluator");
    const id = tool.definition.id;
    this.validateName(id);
    const previous = this.#tools.get(id);
    if (
      previous &&
      (!previous.activate ||
        !previous.declaration ||
        previous.ownerPluginId !== ownerPluginId ||
        previous.version !== version)
    ) {
      throw new Error(`Tool contribution already registered: ${id}`);
    }
    if (
      previous?.declaration &&
      !isDeepStrictEqual(tool.definition, previous.declaration.definition)
    )
      throw new Error("Activated tools differ from manifest declarations");

    this.#tools.set(id, {
      ownerPluginId,
      contribution: tool,
      ...(version ? { version } : {}),
      ...(previous?.declaration ? { declaration: previous.declaration } : {}),
    });
    return () => {
      const current = this.#tools.get(id);
      if (current?.contribution === tool) {
        if (previous?.declaration && !previous.declaration.disposed)
          this.#tools.set(id, this.metadataEntry(previous.declaration));
        else this.#tools.delete(id);
      }
    };
  }

  listAvailable(
    grants:
      | ReadonlySet<PluginPermission>
      | ((definition: ToolDefinition) => boolean),
  ): readonly RegisteredTool[] {
    return [...this.#tools.values()]
      .filter(
        ({ contribution }) =>
          this.enabled(contribution.definition.id) &&
          (typeof grants === "function"
            ? grants(contribution.definition)
            : contribution.definition.requiredPermissions.every((permission) =>
                grants.has(permission),
              )),
      )
      .sort((left, right) =>
        left.contribution.definition.id.localeCompare(
          right.contribution.definition.id,
        ),
      );
  }
}
