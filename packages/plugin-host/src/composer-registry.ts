import { z } from "zod";
import type {
  ComposerContribution,
  ComposerRequest,
  PluginPermission,
  ToolContext,
} from "@anypal/contracts";
import { cancellable } from "./lifecycle";

const id = z.string().min(1).max(200);
const reference = z
  .object({
    providerId: id,
    resourceId: id,
    title: z.string().max(200),
    revision: id.optional(),
  })
  .strict();
const descriptor = z.object({
  id,
  title: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  kind: z.enum(["command", "mentionProvider", "action", "attachmentHandler"]),
  aliases: z
    .array(z.string().regex(/^[a-z][a-z0-9-]{0,49}$/))
    .max(10)
    .optional(),
  configurationUiId: id.optional(),
  handlesSubmit: z.boolean().optional(),
  mimeTypes: z.array(z.string().max(100)).max(20).optional(),
  audioInput: z
    .object({ maxDurationSeconds: z.number().int().min(1).max(120) })
    .strict()
    .optional(),
});
const requestSchema = z
  .object({
    locale: z.string().max(30),
    query: z.string().max(1000000),
    cursor: id.optional(),
    resourceId: id.optional(),
    attachmentId: id.optional(),
    audio: z
      .object({
        mimeType: z.literal("audio/wav"),
        base64: z
          .string()
          .min(60)
          .max(5_120_060)
          .regex(/^[A-Za-z0-9+/]+={0,2}$/),
      })
      .strict()
      .optional(),
    audioSession: z
      .object({
        id: z.string().uuid(),
        operation: z.enum(["chunk", "close"]),
        sequence: z.number().int().min(0).max(1000).optional(),
      })
      .strict()
      .optional(),
    audioTask: z.enum(["transcribe", "polish"]).optional(),
    selection: z
      .object({
        profileId: id,
        model: id,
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
        cliReasoning: id.optional(),
      })
      .strict()
      .optional(),
    attachmentIds: z.array(z.string().uuid()).max(8).optional(),
    contextMode: z.literal("compiled").optional(),
    contextInput: z.string().max(100000).optional(),
  })
  .strict();
const outputs = {
  submit: z
    .object({ sessionId: z.string().uuid(), runId: z.string().uuid() })
    .strict()
    .optional(),
  search: z
    .object({
      items: z
        .array(
          z
            .object({
              id,
              title: z.string().max(200),
              description: z.string().max(2000).optional(),
            })
            .strict(),
        )
        .max(50),
      nextCursor: id.optional(),
    })
    .strict(),
  resolve: z
    .object({
      text: z.string().max(100000),
      revision: id.optional(),
      truncated: z.boolean(),
      consumedReferences: z
        .array(
          z
            .object({
              providerId: id,
              resourceId: z.string().min(1).max(2000),
              revision: id,
            })
            .strict(),
        )
        .max(1000)
        .refine(
          (items) =>
            new Set(
              items.map((item) =>
                JSON.stringify([item.providerId, item.resourceId]),
              ),
            ).size === items.length,
          "Duplicate consumed reference",
        )
        .optional(),
    })
    .strict(),
  execute: z
    .array(
      z.discriminatedUnion("type", [
        z
          .object({
            type: z.literal("insertText"),
            text: z.string().max(20000),
          })
          .strict(),
        z
          .object({
            type: z.literal("appendMessage"),
            text: z.string().min(1).max(4000),
          })
          .strict(),
        z
          .object({
            type: z.literal("attach"),
            attachmentIds: z.array(id).max(8),
          })
          .strict(),
        z.object({ type: z.literal("context"), reference }).strict(),
        z.object({ type: z.literal("configure"), uiId: id }).strict(),
      ]),
    )
    .max(8),
};

export class ComposerRegistry {
  private entries = new Map<
    string,
    { owner: string; contribution: ComposerContribution; signal: AbortSignal }
  >();
  constructor(
    private readonly available: (owner: string, projectId: string) => boolean,
  ) {}
  register(
    owner: string,
    contributions: readonly ComposerContribution[],
    permissions: readonly PluginPermission[],
    signal: AbortSignal,
  ) {
    if (contributions.length > 32)
      throw new Error("Too many composer contributions");
    const seen = new Set<string>();
    for (const item of contributions) {
      descriptor.parse(item);
      if (
        item.configurationUiId &&
        !item.configurationUiId.startsWith(owner + ".")
      )
        throw new Error("Invalid configuration UI ownership");
      if (
        item.handlesSubmit &&
        (!item.submit ||
          !item.requiredPermissions.includes("pal.runs.schedule") ||
          !item.requiredPermissions.includes("pal.runs.delegate"))
      )
        throw new Error(
          "Submission routing requires scheduling and delegation permissions",
        );
      if (
        item.audioInput &&
        (item.kind !== "action" ||
          !item.requiredPermissions.includes("pal.audio.record"))
      )
        throw new Error(
          "Audio input requires an action and audio.record permission",
        );
      if (
        !item.id.startsWith(owner + ".") ||
        this.entries.has(item.id) ||
        seen.has(item.id)
      )
        throw new Error("Invalid composer ownership or duplicate ID");
      if (
        !item.requiredPermissions.every((permission) =>
          permissions.includes(permission),
        )
      )
        throw new Error("Undeclared composer permission");
      if (
        item.kind === "mentionProvider"
          ? !item.search || !item.resolve
          : !item.execute
      )
        throw new Error("Missing composer handler");
      seen.add(item.id);
    }
    for (const contribution of contributions)
      this.entries.set(contribution.id, { owner, contribution, signal });
    return () => {
      for (const key of seen) this.entries.delete(key);
    };
  }
  list(projectId: string) {
    return [...this.entries.values()]
      .filter(
        (item) => !item.signal.aborted && this.available(item.owner, projectId),
      )
      .map((item) => ({
        ...descriptor.parse(item.contribution),
        owner: item.owner,
      }));
  }
  async workspacePlan(
    context: ToolContext,
  ): Promise<
    { id: string; title: string; completedTitle: string } | undefined
  > {
    if (!context.projectId) return undefined;
    let selected:
      | { id: string; title: string; completedTitle: string }
      | undefined;
    for (const [id, entry] of this.entries) {
      if (
        entry.signal.aborted ||
        !this.available(entry.owner, context.projectId)
      )
        continue;
      const preparation = entry.contribution.workspacePreparation;
      if (!preparation) continue;
      const signal = AbortSignal.any([
        entry.signal,
        context.signal,
        AbortSignal.timeout(10000),
      ]);
      const plan = await cancellable(
        preparation.plan({ ...context, signal }),
        signal,
      );
      if (!plan) continue;
      const title = z.string().trim().min(1).max(120).parse(plan.title);
      const completedTitle = z
        .string()
        .trim()
        .min(1)
        .max(120)
        .parse(plan.completedTitle);
      if (selected)
        throw new Error(
          "Multiple workspace preparations are enabled; select one environment",
        );
      selected = { id, title, completedTitle };
    }
    return selected;
  }

  async prepareWorkspace(
    id: string,
    context: ToolContext,
    report: (update: { label: string; detail?: string }) => Promise<void>,
  ): Promise<{ resourceId: string; path: string }> {
    const entry = this.entries.get(id);
    if (
      !context.projectId ||
      !entry ||
      entry.signal.aborted ||
      !this.available(entry.owner, context.projectId) ||
      !entry.contribution.workspacePreparation
    )
      throw new Error("Workspace preparation provider unavailable");
    const signal = AbortSignal.any([
      entry.signal,
      context.signal,
      AbortSignal.timeout(600000),
    ]);
    const result = await cancellable(
      entry.contribution.workspacePreparation.prepare(
        { ...context, signal },
        async (update) => {
          signal.throwIfAborted();
          const value = z
            .object({
              label: z.string().trim().min(1).max(160),
              detail: z.string().max(4000).optional(),
            })
            .strict()
            .parse(update);
          await report({
            label: value.label,
            ...(value.detail ? { detail: value.detail } : {}),
          });
        },
      ),
      signal,
    );
    signal.throwIfAborted();
    if (!this.available(entry.owner, context.projectId))
      throw new Error("Workspace preparation provider disabled");
    return z
      .object({
        resourceId: z.string().min(1).max(160),
        path: z.string().min(1).max(4096),
      })
      .passthrough()
      .parse(result) as { resourceId: string; path: string };
  }
  async call(
    id: string,
    operation: keyof typeof outputs,
    request: ComposerRequest,
    context: ToolContext,
  ) {
    if (!context.projectId) throw new Error("Composer requires project scope");
    const entry = this.entries.get(id);
    if (
      !entry ||
      entry.signal.aborted ||
      !this.available(entry.owner, context.projectId)
    )
      throw new Error("Composer contribution unavailable");
    const handler = entry.contribution[operation];
    if (!handler) throw new Error("Unsupported composer operation");
    if (
      operation === "submit" &&
      (!entry.contribution.handlesSubmit ||
        context.sessionId ||
        !request.selection ||
        (request.contextMode === "compiled") !==
          (request.contextInput !== undefined))
    )
      throw new Error("Invalid new-conversation submission");
    const signal = AbortSignal.any([
      entry.signal,
      context.signal,
      AbortSignal.timeout(
        request.audio || request.audioTask || operation === "submit"
          ? 120000
          : 10000,
      ),
    ]);
    signal.throwIfAborted();
    if (operation !== "submit" && request.query.length > 16000)
      throw new Error("Composer query too large");
    const parsed = requestSchema.parse(request) as ComposerRequest;
    if (
      (parsed.audio || parsed.audioSession || parsed.audioTask) &&
      (operation !== "execute" || !entry.contribution.audioInput)
    )
      throw new Error("Audio input unavailable for this contribution");
    if (
      parsed.audioSession?.operation === "chunk" &&
      (!parsed.audio || parsed.audioSession.sequence === undefined)
    )
      throw new Error("Audio chunk and sequence required");
    if (
      parsed.audioSession?.operation === "close" &&
      (parsed.audio || parsed.audioTask)
    )
      throw new Error("Invalid audio session close");
    if (
      parsed.audio &&
      Buffer.from(parsed.audio.base64, "base64").length >
        44 + entry.contribution.audioInput!.maxDurationSeconds * 32000
    )
      throw new Error("Audio recording exceeds contribution duration limit");
    const result = await cancellable(
      Promise.resolve().then<unknown>(() =>
        handler(parsed, { ...context, signal }),
      ),
      signal,
    );
    if (!this.available(entry.owner, context.projectId))
      throw new Error("Composer contribution disabled");
    const output = outputs[operation].parse(result);
    if (
      operation === "execute" &&
      Array.isArray(output) &&
      output.some((edit) => edit.type === "appendMessage") &&
      !entry.contribution.requiredPermissions.includes("pal.history.write")
    )
      throw new Error(
        "Appending a conversation message requires pal.history.write",
      );
    if (
      operation === "execute" &&
      Array.isArray(output) &&
      output.some(
        (edit) =>
          edit.type === "configure" &&
          edit.uiId !== entry.contribution.configurationUiId,
      )
    )
      throw new Error("Configuration UI must belong to this contribution");
    if (
      operation === "resolve" &&
      output &&
      "consumedReferences" in output &&
      output.consumedReferences?.some(
        (reference) => reference.providerId !== id,
      )
    )
      throw new Error(
        "Resolved context cannot consume another provider's references",
      );
    return output;
  }
}
