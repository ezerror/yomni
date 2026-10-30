import { z } from "zod";
const idSchema = z.string().uuid();

const headers = z.record(z.string().max(100), z.string().max(2000)).optional();
const efforts = z.enum([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "default",
]);
export const saveModelProfileSchema = z.object({
  purpose: z.enum(["chat", "embedding"]).optional(),
  providerId: z.string().max(100).optional(),
  headers,
  modelConfigurations: z
    .record(
      z.string().min(1).max(200),
      z
        .object({
          alias: z.string().trim().max(100).optional(),
          supportsImages: z.boolean().optional(),
          reasoningEfforts: z.array(efforts).min(1).max(8).optional(),
          defaultReasoningEffort: efforts.optional(),
        })
        .strict(),
    )
    .optional(),
  modelBudgets: z
    .record(
      z.string().min(1).max(200),
      z
        .object({
          contextWindowTokens: z
            .number()
            .int()
            .min(16000)
            .max(2000000)
            .optional(),
          contextInputBudget: z
            .number()
            .int()
            .min(16000)
            .max(2000000)
            .optional(),
          maxOutputTokens: z.number().int().min(1).max(2000000).optional(),
        })
        .strict(),
    )
    .optional(),
  contextInputBudget: z.number().int().min(16000).max(2000000).optional(),
  promptCaching: z.boolean().optional(),
  enabled: z.boolean().optional(),
  id: idSchema.optional(),
  name: z.string().trim().min(1).max(80),
  protocol: z.enum(["openai-chat", "anthropic-messages"]),
  baseUrl: z
    .string()
    .url()
    .refine((value) => /^https?:\/\//.test(value), "仅支持 HTTP(S) API 地址"),
  apiKey: z.string().max(10_000).optional(),
  defaultModel: z.string().trim().max(200),
  availableModels: z
    .array(z.string().trim().min(1).max(200))
    .max(500)
    .optional(),
  manualModels: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
  models: z.array(z.string().max(200)).max(500),
});

export const profileEnabledSchema = z.object({
  id: idSchema,
  enabled: z.boolean(),
});
export const duplicateProfileSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(80),
});

export const discoverModelsSchema = z.object({
  purpose: z.enum(["chat", "embedding"]).optional(),
  headers,
  profileId: idSchema.optional(),
  protocol: z.enum(["openai-chat", "anthropic-messages"]),
  baseUrl: z
    .string()
    .url()
    .refine((value) => /^https?:\/\//.test(value), "仅支持 HTTP(S) API 地址"),
  apiKey: z.string().max(10_000).optional(),
  seedModels: z.array(z.string().max(200)).max(500),
});
