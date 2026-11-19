"use client";
import { useRef, useState, type ReactNode } from "react";
import { Popover } from "radix-ui";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Search,
  Settings,
  RotateCcw,
} from "./icons.js";
import { Zap } from "lucide-react";
import { type ModelCapabilitiesProps } from "./model-capabilities.js";
import { ModelBrandIcon } from "./model-brand-icon.js";
import { Tooltip } from "./tooltip.js";
import { cx, useUi } from "./provider.js";
import { Input } from "./primitives.js";
import {
  ModelParameterSelect,
  ModelButton as Button,
} from "./model-controls.js";

export interface ChatModelOption {
  id: string;
  label: string;
  provider: string;
  providerId?: string;
  icon?: ReactNode;
  providerBrand?: string;
  badges?: ReactNode;
  capabilities?: ModelCapabilitiesProps;
  disabled?: boolean;
}
export interface ModelSelectorProps {
  models: readonly ChatModelOption[];
  value: string;
  onValueChange: (value: string) => void | Promise<void>;
  reasoningOptions?: readonly { value: string; label: string }[];
  reasoningValue?: string;
  defaultReasoningValue?: string | undefined;
  onReasoningChange?: (value: string) => void;
  harnessOptions?: readonly { value: string; label: string }[];
  harnessValue?: string;
  onHarnessChange?: ((value: string) => void) | undefined;
  fastMode?: boolean | undefined;
  onFastModeChange?: (enabled: boolean) => void;
  onSettings?: () => void;
  disabled?: boolean;
  locale?: "zh" | "en";
  className?: string;
  labels?: Partial<
    Record<
      | "dialog"
      | "model"
      | "reasoning"
      | "harness"
      | "search"
      | "settings"
      | "choose",
      string
    >
  >;
  status?: ReactNode;
}
export function ModelSelector({
  models,
  value,
  onValueChange,
  reasoningOptions = [],
  reasoningValue,
  defaultReasoningValue,
  onReasoningChange,
  harnessOptions = [],
  harnessValue,
  onHarnessChange,
  fastMode,
  onFastModeChange,
  onSettings,
  disabled,
  locale = "en",
  className,
  labels,
  status,
}: ModelSelectorProps) {
  const { portal } = useUi();
  const zh = locale === "zh";
  const text = {
    choose: zh ? "模型与思考" : "Model and reasoning",
    search: zh ? "搜索模型" : "Search models",
    reasoning: zh ? "思考强度" : "Reasoning",
    harness: zh ? "运行引擎" : "Runtime",
    settings: zh ? "模型设置" : "Model settings",
    ...labels,
  };
  const [open, setOpen] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const current = models.find((model) => model.id === value);
  const levels = reasoningOptions.filter((option) => option.value !== "");
  const reasoning = reasoningOptions.find(
    (option) => option.value === reasoningValue,
  );
  const selected = levels.findIndex(
    (option) => option.value === reasoningValue,
  );
  const resetValue =
    defaultReasoningValue ??
    (reasoningOptions.some((option) => option.value === "")
      ? ""
      : (levels[0]?.value ?? ""));
  const groups = new Map<string, ChatModelOption[]>();
  for (const model of models) {
    if (
      !`${model.label} ${model.provider} ${model.id}`
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    )
      continue;
    const key = model.providerId ?? model.provider;
    groups.set(key, [...(groups.get(key) ?? []), model]);
  }
  async function choose(next: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      if (next !== value) await onValueChange(next);
      setModelsOpen(false);
    } catch {
      /* The owner provides the localized status. */
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <div
      className={cx(
        "yomni-model-controls yomni-model-controls-compact",
        className,
      )}
    >
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setModelsOpen(false);
            setQuery("");
          }
        }}
      >
        <Popover.Trigger asChild>
          <Button
            variant="quiet"
            size="small"
            disabled={disabled || busy}
            className="yomni-model-trigger"
            aria-label={text.choose}
          >
            {current?.icon ?? (
              <ModelBrandIcon model={current?.label ?? ""} size={14} />
            )}
            <span>{current?.label ?? (zh ? "选择模型" : "Choose model")}</span>
            {fastMode && <Zap size={12} />}
            <ChevronDown size={11} />
          </Button>
        </Popover.Trigger>
        <Popover.Portal container={portal ?? undefined}>
          <Popover.Content
            className="yomni-model-selector-card"
            side="top"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            aria-label={text.choose}
          >
            <div className="yomni-model-card-top">
              {onFastModeChange && fastMode !== undefined ? (
                <Button
                  variant="quiet"
                  size="icon"
                  disabled={disabled || busy}
                  aria-label={zh ? "快速模式" : "Fast mode"}
                  aria-pressed={!!fastMode}
                  className="yomni-model-card-fast"
                  onClick={() => onFastModeChange(!fastMode)}
                >
                  <Zap size={14} />
                </Button>
              ) : (
                <span className="yomni-model-card-spacer" />
              )}
              <Popover.Root
                open={modelsOpen}
                onOpenChange={(next) => {
                  setModelsOpen(next);
                  if (!next) setQuery("");
                }}
              >
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    className="yomni-model-card-model"
                    disabled={disabled || busy}
                    aria-label={zh ? "更换模型" : "Change model"}
                  >
                    {reasoningOptions.length > 0 && (
                      <strong>{reasoning?.label ?? text.reasoning}</strong>
                    )}
                    <span>
                      {current?.label ?? (zh ? "选择模型" : "Choose model")}
                      <ChevronRight size={11} />
                    </span>
                  </button>
                </Popover.Trigger>
                <Popover.Portal container={portal ?? undefined}>
                  <Popover.Content
                    className="yomni-model-picker-v2 yomni-model-picker-compact"
                    side="right"
                    align="start"
                    sideOffset={10}
                    collisionPadding={12}
                    aria-label={zh ? "选择模型" : "Choose model"}
                    onKeyDown={(event) => {
                      if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
                      event.preventDefault();
                      const rows = Array.from(
                        list.current?.querySelectorAll<HTMLButtonElement>(
                          ".picker-model:not(:disabled)",
                        ) ?? [],
                      );
                      const index = rows.indexOf(
                        document.activeElement as HTMLButtonElement,
                      );
                      rows[
                        (index +
                          (event.key === "ArrowDown" ? 1 : -1) +
                          rows.length) %
                          rows.length
                      ]?.focus();
                    }}
                  >
                    {models.length > 6 && (
                      <Input
                        label={text.search}
                        hideLabel
                        autoFocus
                        leftIcon={<Search size={14} />}
                        value={query}
                        placeholder={text.search}
                        onChange={setQuery}
                      />
                    )}
                    <div
                      className="yomni-model-picker-list"
                      ref={list}
                      aria-busy={busy}
                    >
                      {Array.from(groups, ([key, options]) => (
                        <section key={key} aria-label={options[0]?.provider}>
                          <h4>{options[0]?.provider}</h4>
                          {options.map((model) => {
                            const button = (
                              <button
                                type="button"
                                key={model.id}
                                className="picker-model"
                                aria-pressed={model.id === value}
                                disabled={disabled || busy || model.disabled}
                                onClick={() => void choose(model.id)}
                              >
                                {model.icon ?? (
                                  <ModelBrandIcon
                                    model={model.label}
                                    size={15}
                                  />
                                )}
                                <span className="yomni-model-choice-name">
                                  {model.label}
                                </span>
                                <span className="yomni-model-check">
                                  {model.id === value && <Check size={13} />}
                                </span>
                              </button>
                            );
                            return model.capabilities ? (
                              <Tooltip
                                key={model.id}
                                content={[
                                  model.capabilities.reasoning &&
                                    (zh ? "推理" : "Reasoning"),
                                  ...(model.capabilities.input ?? []).map(
                                    (input) => {
                                      const mode = input.split("/")[0]!;
                                      return (
                                        (
                                          {
                                            text: zh ? "文本" : "Text",
                                            image: zh ? "图片" : "Image",
                                            audio: zh ? "音频" : "Audio",
                                            video: zh ? "视频" : "Video",
                                          } as Record<string, string>
                                        )[mode] ?? input
                                      );
                                    },
                                  ),
                                  model.capabilities.tools &&
                                    (zh ? "工具调用" : "Tool calls"),
                                  model.capabilities.contextWindow &&
                                    `${zh ? "上下文" : "Context"} ${model.capabilities.contextWindow.toLocaleString()} tokens`,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              >
                                {button}
                              </Tooltip>
                            ) : (
                              button
                            );
                          })}
                        </section>
                      ))}
                      {!groups.size && (
                        <div className="yomni-model-empty">
                          {zh ? "没有匹配的模型" : "No matching models"}
                        </div>
                      )}
                    </div>
                    {onHarnessChange && harnessOptions.length > 1 && (
                      <div className="yomni-model-runtime-choice">
                        <ModelParameterSelect
                          label={text.harness}
                          value={harnessValue ?? ""}
                          options={harnessOptions}
                          onValueChange={onHarnessChange}
                        />
                      </div>
                    )}
                    {onSettings && (
                      <Button
                        variant="quiet"
                        size="small"
                        className="yomni-model-settings-link"
                        onClick={() => {
                          setOpen(false);
                          onSettings();
                        }}
                      >
                        <Settings size={13} />
                        {text.settings}
                      </Button>
                    )}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              {reasoningOptions.length > 0 ? (
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label={zh ? "恢复默认思考强度" : "Reset reasoning"}
                  disabled={disabled || busy || reasoningValue === resetValue}
                  onClick={() => onReasoningChange?.(resetValue)}
                >
                  <RotateCcw size={13} />
                </Button>
              ) : (
                <span className="yomni-model-card-spacer" />
              )}
            </div>
            {levels.length > 1 && (
              <div
                className="yomni-model-reasoning-track"
                data-following={selected < 0 || undefined}
                style={
                  {
                    "--model-reasoning-progress": `${selected < 0 ? 0 : (selected / (levels.length - 1)) * 100}%`,
                  } as React.CSSProperties
                }
              >
                <span className="yomni-model-reasoning-fill" />
                <div className="yomni-model-reasoning-ticks" aria-hidden>
                  {levels.map((option) => (
                    <i key={option.value} />
                  ))}
                </div>
                <input
                  type="range"
                  min={0}
                  max={levels.length - 1}
                  step={1}
                  value={Math.max(0, selected)}
                  aria-label={text.reasoning}
                  aria-valuetext={reasoning?.label ?? text.reasoning}
                  disabled={disabled || busy || !onReasoningChange}
                  onChange={(event) => {
                    const next = levels[Number(event.currentTarget.value)];
                    if (next) onReasoningChange?.(next.value);
                  }}
                />
              </div>
            )}
            {status && (
              <div role="status" className="yomni-model-status">
                {status}
              </div>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {!open && status && (
        <span role="status" className="yomni-model-status">
          {status}
        </span>
      )}
    </div>
  );
}
