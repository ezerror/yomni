import type { ModelProtocol } from "@anypal/contracts";

/** Connection defaults only. Model identities and metadata belong to the catalog. */
export interface ModelProviderPreset {
  readonly id: string;
  readonly name: string;
  readonly protocol: ModelProtocol;
  readonly baseUrl: string;
  readonly keyUrl?: string;
  readonly local?: boolean;
}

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

export const MODEL_PROVIDER_PRESETS: readonly ModelProviderPreset[] = [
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
  openAi("volcengine", "火山方舟", "https://ark.cn-beijing.volces.com/api/v3"),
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
];
