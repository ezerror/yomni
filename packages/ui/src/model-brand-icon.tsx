// Brand assets are provided by @lobehub/icons-static-svg (MIT License).
import { Bot } from "./icons.js";
import { modelBrandAssets as assets } from "./model-brand-assets.js";

const brands: readonly [RegExp, string][] = [
  [/^github$/i, assets.github],
  [/^figma$/i, assets.figma],
  [/^notion$/i, assets.notion],
  [/claude|anthropic/i, assets.anthropic],
  [/deepseek/i, assets.deepseek],
  [/gemini|google/i, assets.gemini],
  [/openrouter/i, assets.openrouter],
  [/opencode/i, assets.opencode],
  [/qwen|dashscope/i, assets.qwen],
  [/silicon/i, assets.silicon],
  [/moonshot|kimi/i, assets.moonshot],
  [/mistral/i, assets.mistral],
  [/minimax/i, assets.minimax],
  [/doubao|volcengine/i, assets.doubao],
  [/zhipu|glm|\bz\.ai\b/i, assets.zhipu],
  [/baidu|qianfan|ernie/i, assets.baidu],
  [/nvidia/i, assets.nvidia],
  [/huggingface/i, assets.huggingface],
  [/ollama/i, assets.ollama],
  [/vllm/i, assets.vllm],
  [/grok|xai/i, assets.xai],
  [/gpt|openai|^o[134]/i, assets.openai],
];

const monochrome = new Set<string>([
  assets.github,
  assets.notion,
  assets.anthropic,
  assets.moonshot,
  assets.ollama,
  assets.openai,
  assets.opencode,
  assets.xai,
]);

/** Canonical visual family for grouping the sign-in methods of the same provider. */
export function modelBrandFamily(id: string) {
  const asset = brands.find(([pattern]) => pattern.test(id))?.[1];
  return (
    (asset &&
      Object.keys(assets).find(
        (key) => assets[key as keyof typeof assets] === asset,
      )) ||
    id.toLowerCase()
  );
}
export function ModelBrandIcon({
  model,
  size = 18,
  className,
}: {
  model: string;
  size?: number;
  className?: string;
}) {
  const source = brands.find(([pattern]) => pattern.test(model))?.[1];
  const classes = [
    "yomni-model-brand-icon",
    source ? "" : "yomni-model-brand-icon-fallback",
    source && monochrome.has(source) ? "yomni-model-brand-icon-monochrome" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  if (source)
    return (
      <img className={classes} src={source} width={size} height={size} alt="" />
    );
  return (
    <span
      className={classes}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <Bot size={Math.round(size * 0.62)} />
    </span>
  );
}
