"use client";
import { createContext, useContext } from "react";
import { Zap } from "lucide-react";
import { Brain, ImageIcon, Info, Wrench } from "./icons.js";
import { Tooltip } from "./tooltip.js";
import { cx, useUi } from "./provider.js";

export const ModelCapabilityDetails = createContext(false);

export interface ModelCapabilitiesProps {
  input?: readonly string[] | undefined;
  reasoning?: boolean | undefined;
  tools?: boolean | undefined;
  contextWindow?: number | undefined;
  className?: string;
  compact?: boolean;
  fastMode?: boolean | undefined;
  reasoningLabels?: readonly string[];
}

/** Describes model capabilities, independently of the host's attachment UI. */
export function ModelCapabilities({
  input,
  reasoning,
  tools,
  contextWindow,
  className,
  compact,
  fastMode,
  reasoningLabels,
}: ModelCapabilitiesProps) {
  const { locale } = useUi();
  const zh = locale !== "en";
  const names: Record<string, string> = zh
    ? { text: "文本", image: "图片", audio: "音频", video: "视频", pdf: "PDF" }
    : {
        text: "Text",
        image: "Image",
        audio: "Audio",
        video: "Video",
        pdf: "PDF",
      };
  const modes = [
    ...new Set(
      input?.map((v) => (v === "application/pdf" ? "pdf" : v.split("/")[0]!)) ??
        [],
    ),
  ];
  const context = contextWindow
    ? contextWindow >= 1_000_000
      ? `${Number((contextWindow / 1_000_000).toFixed(1))}M`
      : `${Math.round(contextWindow / 1000)}K`
    : undefined;
  const inDetails = useContext(ModelCapabilityDetails);
  if (inDetails || compact) {
    const details = [
      reasoning &&
        [zh ? "推理" : "Reasoning", reasoningLabels?.join(" / ")]
          .filter(Boolean)
          .join(" · "),
      fastMode && (zh ? "快速模式" : "Fast mode"),
      ...modes.map((mode) => names[mode] ?? mode),
      !input && (zh ? "输入未知" : "Input unknown"),
      tools && (zh ? "工具调用" : "Tool calls"),
    ].filter(Boolean);
    const description = (
      <span className="picker-capability-details">
        {details.join(" · ")}
        {context && (
          <span>
            {zh ? "上下文窗口" : "Context window"} ·{" "}
            {contextWindow!.toLocaleString()} tokens
          </span>
        )}
      </span>
    );
    if (inDetails) return description;
    const vision = modes.includes("image");
    const other = !reasoning && !vision && !fastMode;
    return (
      <Tooltip content={description}>
        <span
          tabIndex={0}
          className={cx("yomni-model-capabilities-compact", className)}
          role="img"
          aria-label={[
            ...details,
            context && (zh ? "上下文 " : "Context ") + context,
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          {reasoning && (
            <Brain size={14} data-feature="reasoning" aria-hidden />
          )}
          {vision && <ImageIcon size={14} data-feature="image" aria-hidden />}
          {fastMode && <Zap size={14} data-feature="fast" aria-hidden />}
          {other && <Info size={14} aria-hidden />}
        </span>
      </Tooltip>
    );
  }
  return (
    <span
      className={cx("yomni-model-capabilities", className)}
      aria-label={zh ? "模型能力" : "Model capabilities"}
    >
      {reasoning && (
        <Tooltip content={zh ? "支持思考" : "Supports reasoning"}>
          <span className="yomni-model-badge yomni-model-badge-reasoning">
            <Brain size={11} aria-hidden />
            {zh ? "推理" : "Reasoning"}
          </span>
        </Tooltip>
      )}
      {modes.map((mode) => (
        <Tooltip
          key={mode}
          content={`${zh ? "支持输入：" : "Input: "}${names[mode] ?? mode}`}
        >
          <span className="yomni-model-badge">{names[mode] ?? mode}</span>
        </Tooltip>
      ))}
      {!input && (
        <span className="yomni-model-badge yomni-model-badge-unknown">
          {zh ? "输入未知" : "Input unknown"}
        </span>
      )}
      {context && (
        <Tooltip
          content={`${zh ? "上下文窗口：" : "Context window: "}${contextWindow!.toLocaleString()} tokens`}
        >
          <span className="yomni-model-badge">
            {zh ? "上下文 " : "Context "}
            {context}
          </span>
        </Tooltip>
      )}
      {tools && (
        <Tooltip content={zh ? "支持工具调用" : "Supports tool calls"}>
          <span
            className="yomni-model-badge"
            aria-label={zh ? "工具调用" : "Tool calls"}
          >
            <Wrench size={12} aria-hidden />
          </span>
        </Tooltip>
      )}
    </span>
  );
}
