import { z } from "zod";
import { validConversationReporting } from "@yomni/contracts";
const id = z.string().min(1).max(64);
const roleId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
export const item = z
  .object({
    id,
    name: z.string().trim().min(1).max(120),
    icon: z
      .enum(["bot", "code", "compass", "book", "sparkles", "users"])
      .optional(),
    description: z.string().max(2000).optional(),
    kind: z.enum(["default", "agent", "team"]),
  })
  .strict();
const role = z
  .object({
    id: roleId,
    name: z.string().trim().min(1).max(120),
    prompt: z.string().max(32000),
    icon: z
      .enum(["bot", "code", "compass", "book", "sparkles", "users"])
      .optional(),
    tools: z
      .union([z.literal("inherit"), z.array(z.string()).max(256)])
      .optional(),
    selection: z
      .object({
        profileId: z.string(),
        model: z.string(),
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
        harness: z.string().min(1).max(200).optional(),
        fastMode: z.boolean().optional(),
        cliReasoning: z.string().optional(),
      })
      .optional(),
    limits: z
      .object({
        maxSteps: z.number().int().positive().optional(),
        maxTokens: z.number().int().positive().optional(),
        maxDurationMs: z.number().int().positive().optional(),
      })
      .optional(),
    mode: z.enum(["foreground", "background"]).optional(),
  })
  .strict();
export const definition = item
  .extend({
    revision: z.string().min(1).max(120),
    modelPolicy: z.enum(["fixed", "conversation"]).optional(),
    policyMode: z.enum(["snapshot", "latest"]).optional(),
    role: role.optional(),
    members: z.array(role).max(32).optional(),
    reportsTo: z
      .array(z.object({ memberId: roleId, managerId: roleId }).strict())
      .max(32)
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.reportsTo === undefined) return;
    const members = (value.members ?? []).map(({ id }) => id);
    if (
      value.kind !== "team" ||
      !value.role ||
      members.includes(value.id) ||
      members.includes(value.role.id) ||
      !validConversationReporting(members, value.reportsTo)
    )
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reportsTo"],
        message: "Reporting relationships must form a tree within this team",
      });
  });
