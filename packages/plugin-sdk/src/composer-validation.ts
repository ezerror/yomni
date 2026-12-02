import { z } from "zod";
const id = z.string().min(1);
const reference = z
  .object({
    providerId: id,
    resourceId: id,
    title: z.string(),
    revision: id.optional(),
  })
  .strict();
export const composerDescriptorSchema = z.object({
  id,
  title: z.string().min(1),
  description: z.string().optional(),
  kind: z.enum(["command", "mentionProvider", "action", "attachmentHandler"]),
  aliases: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,49}$/)).optional(),
  configurationUiId: id.optional(),
  handlesSubmit: z.boolean().optional(),
  mimeTypes: z.array(z.string()).optional(),
  audioInput: z
    .object({ maxDurationSeconds: z.number().int().min(1) })
    .strict()
    .optional(),
});
export const composerRequestSchema = z
  .object({
    locale: z.string(),
    query: z.string(),
    cursor: id.optional(),
    resourceId: id.optional(),
    attachmentId: id.optional(),
    audio: z
      .object({
        mimeType: z.literal("audio/wav"),
        base64: z
          .string()
          .min(60)
          .regex(/^[A-Za-z0-9+/]+={0,2}$/),
      })
      .strict()
      .optional(),
    audioSession: z
      .object({
        id: z.string().uuid(),
        operation: z.enum(["chunk", "close"]),
        sequence: z.number().int().min(0).optional(),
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
          "ultra",
          "default",
        ]),
        harness: z.string().min(1).max(200).optional(),
        fastMode: z.boolean().optional(),
        cliReasoning: id.optional(),
      })
      .strict()
      .optional(),
    attachmentIds: z.array(z.string().uuid()).optional(),
    contextMode: z.literal("compiled").optional(),
    contextInput: z.string().optional(),
  })
  .strict();
export const composerOutputSchemas = {
  submit: z
    .object({ sessionId: z.string().uuid(), runId: z.string().uuid() })
    .strict()
    .optional(),
  search: z
    .object({
      items: z.array(
        z
          .object({
            id,
            title: z.string(),
            description: z.string().optional(),
          })
          .strict(),
      ),
      nextCursor: id.optional(),
    })
    .strict(),
  resolve: z
    .object({
      text: z.string(),
      revision: id.optional(),
      truncated: z.boolean(),
      consumedReferences: z
        .array(
          z
            .object({
              providerId: id,
              resourceId: z.string().min(1),
              revision: id,
            })
            .strict(),
        )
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
  execute: z.array(
    z.discriminatedUnion("type", [
      z
        .object({
          type: z.literal("insertText"),
          text: z.string(),
        })
        .strict(),
      z
        .object({
          type: z.literal("appendMessage"),
          text: z.string().min(1),
        })
        .strict(),
      z
        .object({
          type: z.literal("attach"),
          attachmentIds: z.array(id),
        })
        .strict(),
      z.object({ type: z.literal("context"), reference }).strict(),
      z.object({ type: z.literal("configure"), uiId: id }).strict(),
    ]),
  ),
};
