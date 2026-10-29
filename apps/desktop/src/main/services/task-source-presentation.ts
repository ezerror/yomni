import { z } from "zod";
import type { TaskSourcePresentation } from "@anypal/contracts";

const label = z
  .string()
  .min(1)
  .max(80)
  .refine((value) => !!value.trim());
const taskSourcePresentationSchema = z
  .object({
    label,
    locales: z
      .record(z.object({ title: label.optional() }).strict())
      .optional(),
    icon: z.enum(["clock", "workflow"]).optional(),
    panel: z
      .object({
        id: z.string().min(1).max(200),
        resource: z.string().min(1).max(200).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** Validate persisted and plugin-supplied task conversation display targets. */
export function isTaskSourcePresentation(
  value: unknown,
): value is TaskSourcePresentation {
  return taskSourcePresentationSchema.safeParse(value).success;
}
