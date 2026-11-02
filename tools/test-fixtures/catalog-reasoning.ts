import type { ModelProfile } from "@anypal/contracts";
export const profile: ModelProfile = {
  id: "service",
  name: "DeepSeek",
  providerId: "deepseek",
  models: ["pro"],
  defaultModel: "pro",
  baseUrl: "https://api.deepseek.com",
  protocol: "openai-chat",
  enabled: true,
  hasApiKey: false,
  updatedAt: "",
};
export const document = {
  deepseek: {
    name: "DeepSeek",
    models: {
      pro: {
        name: "Pro",
        capabilities: {
          reasoning: {
            supported: true,
            toggle: true,
            effort: ["low", "high", "max"],
            default: { type: "effort", value: "high" },
          },
          tools: { supported: true },
        },
        modalities: {
          input: [
            "text",
            "image/png",
            "image/jpeg",
            "audio/wav",
            "application/pdf",
          ],
          output: ["text"],
        },
        api: { "chat-completions": { base_url: "https://api.deepseek.com" } },
        limit: { context: 1048576, output: 393216 },
      },
    },
  },
};
