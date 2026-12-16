import { z } from "zod";
export const identifier = z.string().uuid();
export const replacementCheckInput = z.object({
  profileId: identifier,
  retainedMessageIds: z.array(z.string().min(1)),
}).strict();
export const cliUpgradeInput = z
  .object({
    id: identifier,
    installedVersion: z.string().max(64),
    latestVersion: z.string().max(64),
  })
  .strict();
export const cliResetInput = z
  .object({ id: identifier, token: identifier })
  .strict();
export const discoveryInput = z
  .object({
    adapterId: z.string().min(1).max(80).optional(),
    executable: z.string().trim().min(1).max(4096).optional(),
    version: z.boolean().optional(),
  })
  .strict()
  .refine((input) => !input.executable || !!input.adapterId);
export const connectionInput = z.object({
  id: identifier.optional(),
  name: z.string().trim().min(1).max(80),
  adapterId: z.string().min(1).max(80),
  executable: z.string().trim().min(1).max(4096),
  launchArgs: z
    .array(
      z
        .string()
        .max(4096)
        .refine((value) => !value.includes("\0")),
    )
    .max(32)
    .optional(),
  authentication: z.enum(["cli", "isolated-cli"]),
  enabled: z.boolean(),
  models: z.array(z.string().min(1).max(200)).max(500),
  availableModels: z.array(z.string().min(1).max(200)).max(1000).optional(),
});
export const runInput = z
  .object({
    profileId: identifier,
    selection: z.object({
      profileId: identifier,
      model: z.string().min(1),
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
      cliReasoning: z.string().optional(),
    }),
    executionMode: z.enum(["default", "goal"]).optional(),
    request: z
      .object({
        sessionId: z.string().min(1),
        runId: z.string().min(1),
        projectId: z.string().optional(),
        workspacePath: z.string().optional(),
        workspaceGuard: z.enum(["ask", "allow"]).optional(),
        contextCheckpoint: z.unknown().optional(),
        maxOutputTokens: z.number().int().positive().optional(),
        messages: z.array(
          z
            .object({
              id: z.string(),
              role: z.enum(["system", "user", "assistant", "tool"]),
              content: z.string(),
              createdAt: z.string(),
            })
            .passthrough(),
        ),
        tools: z.array(
          z
            .object({
              id: z.string(),
              title: z.string(),
              description: z.string(),
              inputSchema: z.record(z.unknown()),
              requiredPermissions: z.array(z.string()),
            })
            .passthrough(),
        ),
      })
      .strict(),
  })
  .strict();
