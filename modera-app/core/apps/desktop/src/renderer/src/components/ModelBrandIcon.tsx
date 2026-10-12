// Brand assets are provided by @lobehub/icons-static-svg (MIT License).
import { Bot } from "@modera/ui/icons";
import anthropic from "@lobehub/icons-static-svg/icons/anthropic.svg";
import baidu from "@lobehub/icons-static-svg/icons/baidu-color.svg";
import deepseek from "@lobehub/icons-static-svg/icons/deepseek-color.svg";
import doubao from "@lobehub/icons-static-svg/icons/doubao-color.svg";
import gemini from "@lobehub/icons-static-svg/icons/gemini-color.svg";
import huggingface from "@lobehub/icons-static-svg/icons/huggingface-color.svg";
import minimax from "@lobehub/icons-static-svg/icons/minimax-color.svg";
import mistral from "@lobehub/icons-static-svg/icons/mistral-color.svg";
import moonshot from "@lobehub/icons-static-svg/icons/moonshot.svg";
import nvidia from "@lobehub/icons-static-svg/icons/nvidia-color.svg";
import ollama from "@lobehub/icons-static-svg/icons/ollama.svg";
import openai from "@lobehub/icons-static-svg/icons/openai.svg";
import openrouter from "@lobehub/icons-static-svg/icons/openrouter-color.svg";
import qwen from "@lobehub/icons-static-svg/icons/qwen-color.svg";
import silicon from "@lobehub/icons-static-svg/icons/siliconcloud-color.svg";
import vllm from "@lobehub/icons-static-svg/icons/vllm-color.svg";
import xai from "@lobehub/icons-static-svg/icons/xai.svg";
import zhipu from "@lobehub/icons-static-svg/icons/zhipu-color.svg";

interface Props {
  readonly model: string;
  readonly size?: number;
  readonly className?: string;
}

const brands: readonly [RegExp, string][] = [
  [/claude|anthropic/i, anthropic],
  [/deepseek/i, deepseek],
  [/gemini|google/i, gemini],
  [/openrouter/i, openrouter],
  [/qwen|dashscope/i, qwen],
  [/silicon/i, silicon],
  [/moonshot|kimi/i, moonshot],
  [/mistral/i, mistral],
  [/minimax/i, minimax],
  [/doubao|volcengine/i, doubao],
  [/zhipu|glm/i, zhipu],
  [/baidu|qianfan|ernie/i, baidu],
  [/nvidia/i, nvidia],
  [/huggingface/i, huggingface],
  [/ollama/i, ollama],
  [/vllm/i, vllm],
  [/grok|xai/i, xai],
  [/gpt|openai|^o[134]/i, openai],
];

// Monochrome marks follow the text color; colored brand assets stay unchanged.
const monochrome = new Set([anthropic, moonshot, ollama, openai, xai]);

export function ModelBrandIcon({
  model,
  size = 18,
  className,
}: Props): React.JSX.Element {
  const source = brands.find(([pattern]) => pattern.test(model))?.[1];
  const classes = [
    "model-brand-icon",
    source ? "" : "model-brand-icon-fallback",
    source && monochrome.has(source) ? "model-brand-icon-monochrome" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  if (source)
    return (
      <img className={classes} src={source} width={size} height={size} alt="" />
    );
  return (
    <span className={classes} style={{ width: size, height: size }} aria-hidden>
      <Bot size={Math.round(size * 0.62)} />
    </span>
  );
}
