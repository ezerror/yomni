import { z } from "zod";
import { MAX_ATTACHMENT_BYTES } from "../extensions/attachment-service";

const id = z.string().uuid();
const messageId = z.string().min(1).max(200);
export const composerDraftInputSchema = z
  .object({
    workspaceKey: messageId,
    draftId: id,
    revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
const reference = z
  .object({
    providerId: messageId,
    resourceId: z.string().min(1).max(2000),
    title: messageId,
    revision: messageId.optional(),
  })
  .strict();
export const composerWorkbenchCallSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ready") }).strict(),
  z.object({ kind: z.literal("snapshot") }).strict(),
  z
    .object({
      kind: z.literal("action"),
      id: z.string().min(1).max(120),
      value: z.string().max(400000).optional(),
    })
    .strict(),
  z
    .object({ kind: z.literal("focusDraft"), input: composerDraftInputSchema })
    .strict(),
  z
    .object({
      kind: z.literal("focusMessage"),
      messageId,
      sessionId: id.optional(),
      mode: z.enum(["open", "select"]).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("requestConversation"),
      input: z
        .object({
          workspaceKey: messageId,
          content: z.string().trim().min(1).max(20000),
          contextInput: z.string().trim().min(1).max(200000).optional(),
          references: z.array(reference).max(8),
          sourceMaterial: z
            .object({ id, revision: z.string().regex(/^[a-f0-9]{64}$/) })
            .strict()
            .optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("uploadMaterials"),
      files: z
        .array(
          z
            .object({
              name: z.string().min(1).max(255),
              bytes: z
                .instanceof(Uint8Array)
                .refine((bytes) => bytes.byteLength <= MAX_ATTACHMENT_BYTES),
            })
            .strict(),
        )
        .min(1)
        .max(8),
    })
    .strict(),
  z
    .object({ kind: z.literal("resolveMaterials"), ids: z.array(id).max(8) })
    .strict(),
  z.object({ kind: z.literal("extractMaterial"), id }).strict(),
  z
    .object({
      kind: z.literal("extractAttachment"),
      sessionId: id,
      messageId,
      attachmentId: id,
    })
    .strict(),
]);
