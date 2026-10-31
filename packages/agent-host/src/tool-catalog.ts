import {
  MAX_RESIDENT_TOOLS,
  type AgentToolExecutor,
  type ToolCall,
  type ToolContext,
  type ToolDefinition,
} from "@anypal/contracts";
import { ToolResultStore, resultReadDefinition } from "./tool-result-store";

export const TOOL_SEARCH_NAME = "pal_tool_search";
export const TOOL_CALL_NAME = "pal_tool_call";
export const toolSearchDefinition: ToolDefinition = {
  id: TOOL_SEARCH_NAME,
  title: "Find tools",
  description:
    "Find available tools by exact name or describe the capability you need. Returns full input schemas for up to 8 matches. Use this before calling an on-demand tool through pal_tool_call. An empty query browses the catalog; use nextOffset to continue. Only tools available to this conversation are included.",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string" },
      offset: { type: "integer", minimum: 0 },
    },
    required: ["query"],
    additionalProperties: false,
  },
  requiredPermissions: [],
  loadingMode: "resident",
  concurrency: "independent-read",
  workspaceEffects: "none",
  locales: { zh: { title: "查找工具" } },
};
export const toolCallDefinition: ToolDefinition = {
  id: TOOL_CALL_NAME,
  title: "Call a tool",
  description:
    "Call an on-demand tool after reading its full definition from pal_tool_search. Set tool to its exact name and input to arguments matching its schema. If the definition is no longer visible after context compaction, find it again first. The original tool's permissions and approval still apply.",
  inputSchema: {
    type: "object",
    properties: {
      tool: { type: "string", minLength: 1 },
      input: { type: "object", additionalProperties: true },
    },
    required: ["tool", "input"],
    additionalProperties: false,
  },
  requiredPermissions: [],
  loadingMode: "resident",
  locales: { zh: { title: "调用工具" } },
};

/** One discovery surface for every Agent provider, scoped AFTER role/delegation policy. */
export class ToolCatalogExecutor implements AgentToolExecutor {
  private readonly results = new ToolResultStore();
  constructor(private readonly executor: AgentToolExecutor) {}

  catalog(context?: ToolContext): readonly ToolDefinition[] {
    const tools =
      this.executor.catalog?.(context) ?? this.executor.definitions(context);
    return context &&
      this.results.has(context) &&
      !tools.some((tool) => tool.id === resultReadDefinition.id)
      ? [...tools, resultReadDefinition]
      : tools;
  }

  definitions(context?: ToolContext): readonly ToolDefinition[] {
    const catalog = this.catalog(context);
    const resident = catalog.filter(
      (tool) =>
        tool.loadingMode === "resident" || tool.id === "tool_result_read",
    );
    if (
      resident.filter((tool) => tool.id !== "tool_result_read").length >
      MAX_RESIDENT_TOOLS
    )
      throw new Error(
        `TOOL_RESIDENT_LIMIT: Choose at most ${MAX_RESIDENT_TOOLS} resident tools in Connectors; set the others to On demand.`,
      );
    return catalog.some((tool) => !resident.includes(tool))
      ? [...resident, toolSearchDefinition, toolCallDefinition]
      : resident;
  }

  title(name: string): string {
    return name === TOOL_SEARCH_NAME
      ? toolSearchDefinition.title
      : this.executor.title(name);
  }

  observeToolInput: NonNullable<AgentToolExecutor["observeToolInput"]> = async (
    call,
    context,
  ) => {
    if (call.reset && call.delta) {
      await this.executor.observeToolInput?.({ ...call, delta: "" }, context);
      return this.executor.observeToolInput?.(
        { ...call, reset: false },
        context,
      );
    }
    return this.executor.observeToolInput?.(call, context);
  };

  completedCall(sessionId: string, callId: string) {
    return this.executor.completedCall(sessionId, callId);
  }

  async execute(
    call: ToolCall,
    context: ToolContext,
    maxResultBytes?: number,
    maxResultTokens?: number,
  ): Promise<string> {
    context.signal.throwIfAborted();
    if (call.name === resultReadDefinition.id) {
      try {
        return JSON.stringify(
          this.results.read(
            call.input,
            context,
            maxResultBytes,
            maxResultTokens,
          ),
        );
      } catch (error) {
        if (
          !(error instanceof Error) ||
          error.message !== "RESULT_REFERENCE_UNAVAILABLE"
        )
          return JSON.stringify({
            error: "INVALID_ARGUMENTS",
            message:
              "Read the tool definition again with pal_tool_search, or provide a valid result page reference and offset.",
          });
      }
    }
    if (call.name !== TOOL_SEARCH_NAME)
      return this.executor.execute(
        call,
        context,
        maxResultBytes,
        maxResultTokens,
      );
    const input = call.input as { query?: unknown; offset?: unknown } | null;
    if (
      !input ||
      typeof input.query !== "string" ||
      (input.offset !== undefined &&
        (!Number.isSafeInteger(input.offset) || Number(input.offset) < 0))
    )
      return JSON.stringify({
        error: "INVALID_ARGUMENTS",
        message:
          "Provide a query string and an optional non-negative integer offset.",
      });
    const query = input.query.trim().toLowerCase();
    const terms = query.split(/[\s,;|/]+/).filter(Boolean);
    const matches = this.catalog(context)
      .map((tool) => {
        const name = tool.id.toLowerCase();
        const text =
          `${tool.title} ${tool.description} ${JSON.stringify(tool.locales ?? {})}`.toLowerCase();
        const score =
          (name === query ? 10_000 : name.includes(query) ? 2_000 : 0) +
          terms.reduce(
            (sum, term) =>
              sum +
              (name.includes(term) ? 300 : 0) +
              (text.includes(term) ? 25 : 0),
            0,
          );
        return { tool, score };
      })
      .filter(({ score }) => !query || score > 0)
      .sort(
        (left, right) =>
          right.score - left.score || left.tool.id.localeCompare(right.tool.id),
      );
    const offset = Number(input.offset ?? 0);
    const tools = matches.slice(offset, offset + 8).map(({ tool }) => ({
      name: tool.id,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
    return this.results.format(
      {
        tools,
        total: matches.length,
        ...(offset + tools.length < matches.length
          ? { nextOffset: offset + tools.length }
          : {}),
      },
      context,
      (scope) => {
        const available = new Set(
          this.executor.catalog?.(scope)?.map((tool) => tool.id) ??
            this.executor.definitions(scope).map((tool) => tool.id),
        );
        return tools.every((tool) => available.has(tool.name));
      },
      maxResultBytes,
      undefined,
      maxResultTokens,
    );
  }
}
