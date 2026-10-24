import { z } from "zod";

export const composerDraftBindingSchema = z
  .object({
    workspaceKey: z.string().min(1).max(200),
    draftId: z.string().uuid(),
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    projectId: z.string().min(1).max(200),
    workbenchId: z.string().min(1).max(200),
    surfaceId: z.string().uuid(),
    reference: z
      .object({
        providerId: z.string().min(1).max(200),
        resourceId: z.string().min(1).max(2000),
        title: z.string().min(1).max(200),
        revision: z.string().min(1).max(200).optional(),
      })
      .strict(),
    consumedReferences: z
      .array(
        z
          .object({
            providerId: z.string().min(1).max(200),
            resourceId: z.string().min(1).max(2000),
            revision: z.string().min(1).max(200),
          })
          .strict(),
      )
      .max(16)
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
  .strict();
