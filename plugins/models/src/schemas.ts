import { z } from "zod";

export const id = z.string().trim().min(1).max(200);
export const effort = z.enum([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "default",
]);
export const protocol = z.enum([
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
]);
const strings = z.array(id).max(2000);
const budget = z
  .object({
    contextWindowTokens: z.number().int().positive().optional(),
    contextInputBudget: z.number().int().positive().optional(),
    maxOutputTokens: z.number().int().positive().optional(),
  })
  .strict();
const configuration = z
  .object({
    protocolEndpoints: z
      .record(
        protocol,
        z
          .object({
            baseUrl: z.string().trim().min(1).max(4096),
            model: id.optional(),
          })
          .strict(),
      )
      .optional(),
    disabledCompatibilityHarnesses: z.array(id).max(128).optional(),
    supportsImages: z.boolean().optional(),
    cliImages: z.boolean().optional(),
    cliFiles: z.boolean().optional(),
    supportsFastMode: z.boolean().optional(),
    cliReasoningOptions: z
      .array(z.object({ id, label: id, isDefault: z.boolean().optional(), variantModelId: id.optional() }).strict())
      .max(32)
      .optional(),
    alias: z.string().max(200).optional(),
    reasoningEfforts: z.array(effort).min(1).max(8).optional(),
    defaultReasoningEffort: effort.optional(),
  })
  .strict();
export const saveProfile = z
  .object({
    runtimeProvider: z.object({ owner: id, id }).strict().nullable().optional(),
    id: id.optional(),
    purpose: z.enum(["chat", "embedding"]).optional(),
    providerId: id.optional(),
    name: z.string().trim().min(1).max(200),
    protocol,
    baseUrl: z.string().trim().min(1).max(4096),
    defaultModel: z.string().max(200),
    models: strings,
    availableModels: strings.optional(),
    manualModels: strings.optional(),
    headers: z.record(z.string().max(2000)).optional(),
    modelConfigurations: z.record(configuration).optional(),
    modelBudgets: z.record(budget).optional(),
    contextInputBudget: z.number().int().optional(),
    promptCaching: z.boolean().optional(),
    enabled: z.boolean().optional(),
    apiKey: z.string().max(64000).optional(),
  })
  .strict();
const catalogModel = z
  .object({
    providerId: id,
    providerName: id,
    baseUrl: z.string().max(4096).optional(),
    id,
    name: id,
    contextWindow: z.number().positive().optional(),
    maxOutputTokens: z.number().positive().optional(),
    input: z.array(z.string()).max(32),
    output: z.array(z.string()).max(32),
    reasoning: z.boolean().optional(),
    reasoningEfforts: z.array(effort).max(8).optional(),
    defaultReasoningEffort: effort.optional(),
    supportsReasoningToggle: z.boolean().optional(),
    tools: z.boolean().optional(),
  })
  .strict();
export const publicProfile = saveProfile
  .omit({ apiKey: true })
  .extend({
    id,
    runtimeProvider: z.object({ owner: id, id }).strict().optional(),
    baseUrl: z.string().max(4096),
    modelConfigurations: z
      .record(
        configuration.extend({
          reasoningEfforts: z.array(effort).max(8).optional(),
        }),
      )
      .optional(),
    enabled: z.boolean(),
    hasApiKey: z.boolean(),
    updatedAt: z.string().datetime(),
    nativeProfileId: id.optional(),
    modelCatalog: z.record(catalogModel).optional(),
    workerRoutes: z
      .record(
        z
          .object({
            "openai-responses": z.enum(["direct", "compatible"]).optional(),
            "anthropic-messages": z.enum(["direct", "compatible"]).optional(),
          })
          .strict(),
      )
      .optional(),
    connection: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("api"), protocol }).strict(),
        z.object({ kind: z.literal("account"), accountId: id }).strict(),
        z
          .object({
            kind: z.literal("agent"),
            adapterId: id,
            adapterName: id.optional(),
            instanceId: id,
          })
          .strict(),
      ])
      .optional(),
  })
  .strict();
export const publication = z
  .object({
    id,
    kind: z.enum(["api", "cli", "account"]),
    protocols: z.array(protocol).max(3).optional(),
    workerProtocols: z.array(protocol).max(3).optional(),
    profiles: z.array(publicProfile).max(1000),
    service: z
      .object({
        id,
        contract: id,
        apiVersion: z.number().int().positive(),
        transport: z.enum(["clone", "reference"]).optional(),
      })
      .strict(),
    endpoints: z
      .object({
        id,
        contract: id,
        apiVersion: z.number().int().positive(),
        transport: z.enum(["clone", "reference"]).optional(),
      })
      .strict()
      .optional(),
    embeddings: z
      .object({
        id,
        contract: z.literal("yomni.models.embeddings"),
        apiVersion: z.literal(1),
        transport: z.literal("clone").optional(),
      })
      .strict()
      .optional(),
    workerTransport: z
      .object({
        id,
        contract: z.literal("yomni.models.worker-transport"),
        apiVersion: z.literal(1),
        transport: z.literal("reference"),
      })
      .strict()
      .optional(),
    agentRuntime: z
      .object({
        id,
        contract: z.literal("yomni.agent.runtime"),
        apiVersion: z.literal(1),
        transport: z.literal("reference"),
      })
      .strict()
      .optional(),
  })
  .strict();
export const selection = z
  .object({
    profileId: id,
    model: id,
    reasoningEffort: effort,
    harness: z.string().min(1).max(200).optional(),
    fastMode: z.boolean().optional(),
    cliReasoning: id.optional(),
  })
  .strict();
export const empty = z.object({}).strict();
export const target = z.object({ id }).strict();
