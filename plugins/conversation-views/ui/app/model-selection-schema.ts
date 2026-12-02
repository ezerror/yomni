import { z } from "zod";

export const workbenchSelectionSchema = z
  .object({
    profileId: z.string().min(1).max(200),
    model: z.string().min(1).max(400),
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
    cliReasoning: z.string().max(200).optional(),
  })
  .strict();
