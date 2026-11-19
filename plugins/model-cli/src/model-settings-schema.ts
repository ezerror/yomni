import { z } from "zod";
const id = z.string().trim().min(1).max(200);
const effort = z.enum([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "default",
]);
export const modelConfiguration = z
  .object({
    defaultHarness: id.optional(),
    supportsImages: z.boolean().optional(),
    cliImages: z.boolean().optional(),
    cliFiles: z.boolean().optional(),
    supportsFastMode: z.boolean().optional(),
    cliReasoningOptions: z
      .array(z.object({ id, label: id }).strict())
      .max(32)
      .optional(),
    alias: z.string().max(200).optional(),
    reasoningEfforts: z.array(effort).min(1).max(8).optional(),
    defaultReasoningEffort: effort.optional(),
  })
  .strict()
  .refine(
    (value) =>
      !value.defaultReasoningEffort ||
      !value.reasoningEfforts ||
      value.reasoningEfforts.includes(value.defaultReasoningEffort),
    "Default reasoning must be an available level",
  );
export const modelBudget = z
  .object({
    contextWindowTokens: z.number().int().positive().max(2000000).optional(),
    contextInputBudget: z.number().int().positive().max(2000000).optional(),
    maxOutputTokens: z.number().int().positive().max(2000000).optional(),
  })
  .strict();
