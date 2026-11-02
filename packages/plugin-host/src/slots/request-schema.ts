import { z } from "zod";
const mount = z.string().uuid();
const context = z.record(z.unknown());
export const slotRequestSchema = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("mount"),
      slot: z.string().min(1),
      context,
    })
    .strict(),
  z.object({ operation: z.literal("snapshot"), mount }).strict(),
  z.object({ operation: z.literal("dispose"), mount }).strict(),
  z.object({ operation: z.literal("update"), mount, context }).strict(),
  z
    .object({
      operation: z.literal("invoke"),
      mount,
      handle: z.string().uuid(),
      command: z.string().min(1),
      input: z.unknown(),
      readOnly: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("module"),
      mount,
      handle: z.string().uuid(),
    })
    .strict(),
]);
