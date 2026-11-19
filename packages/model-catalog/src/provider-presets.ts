import type { ModelProtocol } from "@yomni/contracts";
import type { ModelPurpose } from "./model-purpose";

/** Connection defaults only. Model identities and metadata belong to the catalog. */
export interface ModelProviderPreset {
  readonly id: string;
  readonly name: string;
  readonly protocol: ModelProtocol;
  readonly baseUrl: string;
  readonly keyUrl?: string;
  readonly local?: boolean;
  readonly purposes?: readonly ModelPurpose[];
}

export function providerSupportsPurpose(
  preset: ModelProviderPreset,
  purpose: ModelPurpose,
): boolean {
  return preset.purposes?.includes(purpose) ?? purpose === "chat";
}

// Verified 2026-10-30: the existing base URL accepts OpenAI-shaped text
// embeddings (model + input, data[].embedding). Absence is not a claim that the
// vendor has no embedding product; other compatible endpoints can use custom.
const EMBEDDING_PROVIDER_DOCS: Readonly<Record<string, string>> = {
  openai: "https://developers.openai.com/api/docs/guides/embeddings",
  google: "https://ai.google.dev/gemini-api/docs/openai/#embeddings",
  "siliconflow-cn":
    "https://docs.siliconflow.cn/docs/usercases/use-siliconcloud-in-obsidian",
  openrouter: "https://openrouter.ai/docs/api_reference/embeddings",
  mistral: "https://docs.mistral.ai/api/endpoint/embeddings",
  together: "https://www.together.ai/blog/embeddings-endpoint-release",
  "alibaba-cn":
    "https://help.aliyun.com/zh/model-studio/text-embedding-synchronous-api",
  volcengine:
    "https://api.volcengine.com/api-docs/view?action=Embeddings&serviceCode=ark&version=2024-01-01",
  zhipuai: "https://docs.bigmodel.cn/api-reference/模型-api/文本嵌入",
  ollama: "https://docs.ollama.com/api/openai-compatibility#v1embeddings",
  vllm: "https://docs.vllm.ai/en/latest/serving/online_serving/",
};

function openAi(
  id: string,
  name: string,
  baseUrl: string,
  keyUrl?: string,
): ModelProviderPreset {
  return {
    id,
    name,
    baseUrl,
    protocol: "openai-chat",
    ...(keyUrl ? { keyUrl } : {}),
  };
}

export const MODEL_PROVIDER_PRESETS: readonly ModelProviderPreset[] = (
  [
    openAi(
      "openai",
      "OpenAI",
      "https://api.openai.com/v1",
      "https://platform.openai.com/api-keys",
    ),
    {
      id: "anthropic",
      name: "Anthropic",
      protocol: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      keyUrl: "https://console.anthropic.com/settings/keys",
    },
    openAi(
      "deepseek",
      "DeepSeek",
      "https://api.deepseek.com",
      "https://platform.deepseek.com/api_keys",
    ),
    openAi(
      "kimi-coding",
      "Kimi Code",
      "https://api.kimi.com/coding/v1",
      "https://www.kimi.com/code/console",
    ),
    openAi(
      "glm-coding-plan-cn",
      "GLM Coding Plan (CN)",
      "https://open.bigmodel.cn/api/coding/paas/v4",
      "https://www.bigmodel.cn/coding-plan/personal/usage",
    ),
    openAi(
      "glm-coding-plan-global",
      "GLM Coding Plan (Global)",
      "https://api.z.ai/api/coding/paas/v4",
      "https://z.ai/manage-apikey/coding-plan/personal/my-plan",
    ),
    openAi(
      "opencode-go-plan",
      "OpenCode Go",
      "https://opencode.ai/zen/go/v1",
      "https://opencode.ai/console",
    ),
    openAi(
      "google",
      "Google Gemini",
      "https://generativelanguage.googleapis.com/v1beta/openai",
      "https://aistudio.google.com/apikey",
    ),
    openAi(
      "siliconflow-cn",
      "SiliconFlow 硅基流动",
      "https://api.siliconflow.cn/v1",
      "https://cloud.siliconflow.cn/account/ak",
    ),
    openAi(
      "openrouter",
      "OpenRouter",
      "https://openrouter.ai/api/v1",
      "https://openrouter.ai/keys",
    ),
    openAi("xai", "xAI Grok", "https://api.x.ai/v1"),
    openAi("mistral", "Mistral AI", "https://api.mistral.ai/v1"),
    openAi("together", "Together AI", "https://api.together.xyz/v1"),
    openAi("nvidia", "NVIDIA NIM", "https://integrate.api.nvidia.com/v1"),
    openAi("huggingface", "Hugging Face", "https://router.huggingface.co/v1"),
    openAi(
      "alibaba-cn",
      "阿里云百炼 Qwen",
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
    ),
    openAi(
      "volcengine",
      "火山方舟",
      "https://ark.cn-beijing.volces.com/api/v3",
    ),
    openAi("qianfan", "百度千帆", "https://qianfan.baidubce.com/v2"),
    openAi("moonshotai-cn", "Moonshot Kimi", "https://api.moonshot.cn/v1"),
    openAi("zhipuai", "智谱 GLM", "https://open.bigmodel.cn/api/paas/v4"),
    openAi("minimax-cn", "MiniMax", "https://api.minimaxi.com/v1"),
    {
      ...openAi("ollama", "Ollama（本地）", "http://localhost:11434/v1"),
      local: true,
    },
    {
      ...openAi("vllm", "vLLM（本地）", "http://localhost:8000/v1"),
      local: true,
    },
    openAi("custom", "自定义服务", ""),
  ] satisfies readonly ModelProviderPreset[]
).map((preset) => ({
  ...preset,
  purposes:
    preset.id === "custom" || Object.hasOwn(EMBEDDING_PROVIDER_DOCS, preset.id)
      ? (["chat", "embedding"] as const)
      : (["chat"] as const),
}));
