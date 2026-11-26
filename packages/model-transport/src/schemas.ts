import { z } from "zod";
const id = z.string().min(1).max(200);
const json = z.record(z.unknown());
const toolCall = z.object({ id, name: id, input: json }).strict();
const message = z
  .object({
    id,
    createdAt: z.string().max(100),
    role: z.enum(["system", "user", "assistant", "tool"]),
    content: z.string(),
    thinking: z.string().optional(),
    images: z
      .array(
        z
          .object({
            data: z.string(),
            mimeType: z.string().min(1).max(100),
            filename: z.string().optional(),
          })
          .strict()
          // Older tool results saved display metadata alongside the image.
          .transform(({ data, mimeType }) => ({ data, mimeType })),
      )
      .max(32)
      .optional(),
    toolCallId: id.optional(),
    toolCalls: z.array(toolCall).max(16).optional(),
    outcome: z.string().max(100).optional(),
    modelBlocks: z.array(json).optional(),
  })
  .strict();
export const request = z
  .object({
    profileId: id,
    model: id,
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
    requestId: z
      .string()
      .min(1)
      .max(512)
      .regex(/^[^\r\n]*$/)
      .optional(),
    messages: z.array(message).max(10000),
    tools: z
      .array(
        z.object({ id, description: z.string(), inputSchema: json }).strict(),
      )
      .max(2000),
    maxOutputTokens: z.number().int().min(1).max(2000000).optional(),
    extraBody: json.optional(),
    retryLimit: z.number().int().min(0).max(5).optional(),
    routing: z
      .object({ dispatcher: id, search: id.optional() })
      .strict()
      .optional(),
  })
  .strict();
