import { z } from "zod";
import { CONTEXT_CATEGORIES } from "@anypal/contracts";

const common = {
  contextCategory: z.enum(CONTEXT_CATEGORIES).optional(),
  id: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(500),
  purpose: z.literal("mode").optional(),
  when: z
    .object({
      anyToolAvailable: z
        .array(z.string().regex(/^[a-zA-Z0-9_]{1,64}$/))
        .min(1)
        .max(100),
    })
    .strict()
    .optional(),
};
export const promptSectionsSchema = z
  .array(
    z.discriminatedUnion("mode", [
      z
        .object({
          ...common,
          mode: z.literal("static"),
          text: z.string().trim().min(1).max(4000),
        })
        .strict(),
      z.object({ ...common, mode: z.literal("dynamic") }).strict(),
    ]),
  )
  .max(8)
  .refine(
    (items) => new Set(items.map((item) => item.id)).size === items.length,
    "Duplicate prompt section declaration",
  );
