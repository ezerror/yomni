import { z } from "zod";
import type {
  ConversationExecutorCatalog,
  ConversationExecutorDefinition,
  ConversationExecutorRef,
  ToolContext,
} from "@anypal/contracts";

const id = z.string().min(1).max(64);
const item = z
  .object({
    id,
    name: z.string().trim().min(1).max(120),
    icon: z
      .enum(["bot", "code", "compass", "book", "sparkles", "users"])
      .optional(),
    description: z.string().max(2000).optional(),
    kind: z.enum(["default", "agent", "team"]),
  })
  .strict();
const role = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    name: z.string().trim().min(1).max(120),
    prompt: z.string().max(32000),
    icon: z
      .enum(["bot", "code", "compass", "book", "sparkles", "users"])
      .optional(),
    tools: z
      .union([z.literal("inherit"), z.array(z.string()).max(256)])
      .optional(),
    selection: z
      .object({
        profileId: z.string(),
        model: z.string(),
        reasoningEffort: z.enum([
          "none",
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh",
          "max",
          "default",
        ]),
        cliReasoning: z.string().optional(),
      })
      .optional(),
    limits: z
      .object({
        maxSteps: z.number().int().positive().optional(),
        maxTokens: z.number().int().positive().optional(),
        maxDurationMs: z.number().int().positive().optional(),
      })
      .optional(),
    mode: z.enum(["foreground", "background"]).optional(),
  })
  .strict();
const definition = item
  .extend({
    revision: z.string().min(1).max(120),
    modelPolicy: z.enum(["fixed", "conversation"]).optional(),
    policyMode: z.enum(["snapshot", "latest"]).optional(),
    role: role.optional(),
    members: z.array(role).max(32).optional(),
  })
  .strict();
export interface ExecutorSource {
  readonly id: string;
  readonly owner: string;
  readonly content: Readonly<Record<string, unknown>>;
}
export interface ExecutorCatalogPorts {
  sources(context: ToolContext): readonly ExecutorSource[];
  invoke(
    source: string,
    operation: "list" | "resolve",
    input: unknown,
    context: ToolContext,
  ): Promise<unknown>;
}

/** Public provider contributions are the only source of selectable executors. */
export class ExecutorCatalogService {
  constructor(private readonly ports: ExecutorCatalogPorts) {}
  available(reference: ConversationExecutorRef, context: ToolContext): boolean {
    try {
      return this.ports
        .sources(context)
        .some((source) => source.id === reference.source);
    } catch {
      return false;
    }
  }
  async list(context: ToolContext): Promise<ConversationExecutorCatalog> {
    const sources = this.ports.sources(context);
    const results = await Promise.allSettled(
      sources.map(async (source) => {
        const values = z
          .array(item)
          .max(200)
          .parse(await this.ports.invoke(source.id, "list", {}, context));
        if (new Set(values.map((entry) => entry.id)).size !== values.length)
          throw new Error("Duplicate executor ID");
        return values.map((value) => ({
          ...value,
          reference: { source: source.id, id: value.id },
        }));
      }),
    );
    context.signal.throwIfAborted();
    return {
      items: results.flatMap((result) =>
        result.status === "fulfilled" ? result.value : [],
      ),
      managers: sources.flatMap<
        ConversationExecutorCatalog["managers"][number]
      >((source) =>
        source.content.settings === true
          ? [
              {
                source: source.id,
                title: String(source.content.title ?? "智能体"),
                settingsId: source.owner,
              },
            ]
          : typeof source.content.panelId === "string" &&
              source.content.panelId.startsWith(source.owner + ".")
            ? [
                {
                  source: source.id,
                  title: String(source.content.title ?? "智能体"),
                  panelId: source.content.panelId,
                },
              ]
            : [],
      ),
      unavailable: results.flatMap((result, index) =>
        result.status === "rejected"
          ? [String(sources[index]!.content.title ?? "智能体")]
          : [],
      ),
    };
  }
  async resolve(
    reference: ConversationExecutorRef,
    context: ToolContext,
  ): Promise<{ owner: string; definition: ConversationExecutorDefinition }> {
    const source = this.ports
      .sources(context)
      .find((value) => value.id === reference.source);
    if (!source)
      throw new Error("所选智能体已不可用，请启用来源插件或重新选择");
    let value: z.infer<typeof definition>;
    try {
      value = definition.parse(
        await this.ports.invoke(
          source.id,
          "resolve",
          { id: reference.id },
          context,
        ),
      );
    } catch (error) {
      context.signal.throwIfAborted();
      console.warn(
        "Executor definition could not be resolved",
        source.id,
        error,
      );
      throw new Error("无法读取所选智能体，请打开管理页检查配置后重试");
    }
    context.signal.throwIfAborted();
    if (
      value.id !== reference.id ||
      (value.kind !== "default" && !value.role) ||
      (value.kind === "default" && (value.role || value.members?.length))
    )
      throw new Error("智能体配置不完整，请打开管理页检查后重试");
    if (
      new Set(value.members?.map((member) => member.id)).size !==
      (value.members?.length ?? 0)
    )
      throw new Error("团队成员重复，请检查团队配置");
    return {
      owner: source.owner,
      definition: value as ConversationExecutorDefinition,
    };
  }
}
