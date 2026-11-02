import { z } from "zod";
export const annotationSchema = z
  .object({
    id: z.string(),
    number: z.number().int(),
    pageId: z.string(),
    url: z.string(),
    title: z.string(),
    comment: z.string(),
    mode: z.enum(["element", "region"]),
    selector: z.string().optional(),
    text: z.string(),
    context: z.string(),
    bounds: z
      .object({
        x: z.number().finite(),
        y: z.number().finite(),
        width: z.number().finite().nonnegative(),
        height: z.number().finite().nonnegative(),
      })
      .strict(),
  })
  .strict()
  .transform(({ selector, ...value }) => ({
    ...value,
    ...(selector === undefined ? {} : { selector }),
  }));
export const attachmentSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(200),
    size: z.number().int().nonnegative(),
    previewText: z.string().max(120).optional(),
    browserAnnotation: annotationSchema.optional(),
  })
  .strict();
