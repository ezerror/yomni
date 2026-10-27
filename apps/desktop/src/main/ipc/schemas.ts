import { z } from "zod";

export const idSchema = z.string().uuid();

export {
  saveModelProfileSchema,
  profileEnabledSchema,
  duplicateProfileSchema,
  discoverModelsSchema,
} from "./model-schemas";

export const startRunSchema = z.object({
  executor: z
    .object({
      source: z.string().min(1).max(120),
      id: z.string().min(1).max(64),
    })
    .strict()
    .optional(),
  workspacePath: z.string().min(1).max(4096).optional(),
  workspaceGuard: z.enum(["ask", "allow"]).optional(),
  executionMode: z.enum(["default", "plan", "goal"]).optional(),
  contextMode: z.literal("compiled").optional(),
  contextInput: z.string().max(100000).optional(),
  attachmentIds: z.array(idSchema).max(8).default([]),
  projectId: z.string().min(1).max(80),
  sessionId: idSchema,
  content: z.string().trim().max(1_000_000),
  selection: z.object({
    cliReasoning: z.string().min(1).max(100).optional(),
    profileId: idSchema,
    model: z.string().trim().min(1).max(200),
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
  }),
});
