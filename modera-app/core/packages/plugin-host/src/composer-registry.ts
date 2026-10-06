import { z } from "zod";
import type {
  ComposerContribution,
  ComposerRequest,
  PluginPermission,
  ToolContext,
} from "@modera/contracts";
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
  mimeTypes: z.array(z.string().max(100)).max(20).optional(),
  audioInput: z.object({ maxDurationSeconds: z.number().int().min(1).max(120) }).strict().optional(),
});
const requestSchema = z
  .object({
    locale: z.string().max(30),
    query: z.string().max(16000),
    cursor: id.optional(),
    resourceId: id.optional(),
    attachmentId: id.optional(),
    audio: z.object({ mimeType: z.literal("audio/wav"), base64: z.string().min(60).max(5_120_060).regex(/^[A-Za-z0-9+/]+={0,2}$/) }).strict().optional(),
  })
  .strict();
const outputs = {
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
      consumedReferences: z.array(z.object({ providerId: id, resourceId: z.string().min(1).max(2000), revision: id }).strict()).max(1000).refine(items => new Set(items.map(item => JSON.stringify([item.providerId, item.resourceId]))).size === items.length, "Duplicate consumed reference").optional(),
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
            type: z.literal("attach"),
            attachmentIds: z.array(id).max(8),
          })
          .strict(),
        z.object({ type: z.literal("context"), reference }).strict(),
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
      if (item.audioInput && (item.kind !== "action" || !item.requiredPermissions.includes("audio.record")))
        throw new Error("Audio input requires an action and audio.record permission");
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
    const signal = AbortSignal.any([
      entry.signal,
      context.signal,
      AbortSignal.timeout(request.audio ? 120000 : 10000),
    ]);
    signal.throwIfAborted();
    const parsed = requestSchema.parse(request) as ComposerRequest;
    if (parsed.audio && (operation !== "execute" || !entry.contribution.audioInput))
      throw new Error("Audio input unavailable for this contribution");
    if (parsed.audio && Buffer.from(parsed.audio.base64, "base64").length > 44 + entry.contribution.audioInput!.maxDurationSeconds * 32000)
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
    if (operation === "resolve" && "consumedReferences" in output && output.consumedReferences?.some(reference => reference.providerId !== id)) throw new Error("Resolved context cannot consume another provider's references");
    return output;
  }
}
