import type { ModelProfile } from "@anypal/contracts";
import { withCatalogModels } from "@anypal/model-catalog";

export const reasoningOptionProfile: ModelProfile = withCatalogModels(
  {
    id: "api",
    name: "API model options",
    providerId: "example.provider",
    enabled: true,
    protocol: "openai-chat",
    baseUrl: "https://secret-endpoint.invalid",
    headers: { "x-private-header": "secret-header" },
    defaultModel: "plain",
    models: ["plain", "automatic", "power", "custom"],
    availableModels: ["power", "custom"],
    hasApiKey: true,
    updatedAt: "",
    modelConfigurations: {
      plain: { defaultReasoningEffort: "max" },
      power: { reasoningEfforts: ["medium"], defaultReasoningEffort: "high" },
      custom: {
        reasoningEfforts: ["none", "minimal", "xhigh"],
        defaultReasoningEffort: "xhigh",
      },
    },
  },
  [
    {
      providerId: "example.provider",
      providerName: "Provider",
      id: "plain",
      name: "Plain",
      input: ["text"],
      output: ["text"],
      reasoning: false,
    },
    {
      providerId: "example.provider",
      providerName: "Provider",
      id: "automatic",
      name: "Automatic",
      input: ["text"],
      output: ["text"],
      reasoning: true,
    },
    {
      providerId: "example.provider",
      providerName: "Provider",
      id: "power",
      name: "Power",
      input: ["text"],
      output: ["text"],
      reasoning: true,
      reasoningEfforts: ["low", "high", "max"],
      defaultReasoningEffort: "max",
    },
  ],
);
