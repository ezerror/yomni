import { z } from "zod";
import type { NativeConversationInput } from "@yomni/contracts";

/** Shared by isolated frontends and admitted host workbench leases. */
export const nativeConversationInputSchema = z
  .object({
    workspaceKey: z.string().min(1).max(200),
    canvasId: z.string().min(1).max(80).optional(),
    content: z.string().trim().min(1),
    hidden: z.boolean().optional(),
    modelId: z.string().min(1).max(300).optional(),
    reasoningEffort: z
      .enum([
        "none",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "default",
      ])
      .optional(),
    workspacePath: z.string().min(1).max(4096).optional(),
    workspaceGuard: z.enum(["ask", "allow"]).optional(),
    contextInput: z.string().trim().min(1).optional(),
    sourceMaterial: z
      .object({
        id: z.string().uuid(),
        revision: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .optional(),
    references: z.array(
      z
        .object({
          providerId: z.string().min(1).max(200),
          resourceId: z.string().min(1).max(200),
          title: z.string().min(1).max(200),
          revision: z.string().min(1).max(200).optional(),
        })
        .strict(),
    ),
  })
  .strict();

export function parseNativeConversationInput(
  value: unknown,
): NativeConversationInput {
  const input = nativeConversationInputSchema.parse(value);
  return {
    workspaceKey: input.workspaceKey,
    content: input.content,
    ...(input.canvasId ? { canvasId: input.canvasId } : {}),
    ...(input.hidden !== undefined ? { hidden: input.hidden } : {}),
    ...(input.modelId ? { modelId: input.modelId } : {}),
    ...(input.reasoningEffort
      ? { reasoningEffort: input.reasoningEffort }
      : {}),
    ...(input.workspacePath ? { workspacePath: input.workspacePath } : {}),
    ...(input.workspaceGuard ? { workspaceGuard: input.workspaceGuard } : {}),
    ...(input.contextInput ? { contextInput: input.contextInput } : {}),
    ...(input.sourceMaterial ? { sourceMaterial: input.sourceMaterial } : {}),
    references: input.references.map((reference) => ({
      providerId: reference.providerId,
      resourceId: reference.resourceId,
      title: reference.title,
      ...(reference.revision ? { revision: reference.revision } : {}),
    })),
  };
}
