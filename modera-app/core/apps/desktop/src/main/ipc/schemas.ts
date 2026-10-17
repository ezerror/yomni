import { z } from "zod";

export const idSchema = z.string().uuid();
export const conversationUpdateSchema = z.object({
  id: idSchema,
  patch: z
    .object({
      title: z.string().trim().min(1).max(120).optional(),
      pinned: z.boolean().optional(),
      pinScope: z.enum(["project", "global"]).optional(),
      archived: z.boolean().optional(),
      hidden: z.boolean().optional(),
      goalAction: z.enum(["pause", "resume", "clear", "complete"]).optional(),
    })
    .strict(),
});

export {
  saveModelProfileSchema,
  profileEnabledSchema,
  duplicateProfileSchema,
  discoverModelsSchema,
} from "./model-schemas";

export const startRunSchema = z.object({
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
    ]),
  }),
});
