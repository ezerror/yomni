import { z } from "zod";
import type { PluginSlotRequest } from "@anypal/contracts";
import {
  frontendServiceCallSchema,
  frontendServiceOpenSchema,
  frontendServiceChannelSchema,
} from "../frontend-service-broker";
const mount = z.string().uuid();
const context = z.record(z.unknown());
const serviceRequest = z.discriminatedUnion("operation", [
  frontendServiceCallSchema.extend({ operation: z.literal("call") }).strict(),
  frontendServiceOpenSchema.extend({ operation: z.literal("open") }).strict(),
  frontendServiceChannelSchema
    .extend({ operation: z.literal("next") })
    .strict(),
  frontendServiceChannelSchema
    .extend({ operation: z.literal("close") })
    .strict(),
]);
export const slotRequestSchema: z.ZodType<PluginSlotRequest> = z.lazy(() =>
  z.discriminatedUnion("operation", [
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
    z
      .object({
        operation: z.literal("service"),
        mount,
        handle: z.string().uuid(),
        request: serviceRequest,
      })
      .strict(),
    z
      .object({
        operation: z.literal("nested"),
        mount,
        handle: z.string().uuid(),
        request: slotRequestSchema,
      })
      .strict(),
  ]),
);
