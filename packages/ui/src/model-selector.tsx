"use client";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Popover, DropdownMenu } from "radix-ui";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Search,
  Settings,
  RotateCcw,
} from "./icons.js";
import { Zap, ListFilter, Cpu, Pi } from "lucide-react";
import { YomniLogo } from "./yomni-logo.js";
import { type ModelCapabilitiesProps } from "./model-capabilities.js";
import { ModelBrandIcon } from "./model-brand-icon.js";
import { Tooltip } from "./tooltip.js";
import { cx, useUi } from "./provider.js";
import { ModelButton as Button } from "./model-controls.js";
import { PanelTransition } from "./panel-transition.js";
import { ModelEffortSlider } from "./model-effort-slider.js";

function EngineMark({ name }: { name: string }) {
  if (name.toLowerCase() === "yomni")
    return <YomniLogo width={15} height={15} />;
  if (name.toLowerCase() === "pi")
    return <Pi size={15} className="yomni-engine-pi" />;
  return <ModelBrandIcon model={name} size={15} />;
}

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
  const [engineOpen, setEngineOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const modelControl = useRef<HTMLButtonElement>(null);
  const previousView = useRef(false);
  useLayoutEffect(() => {
    if (previousView.current && !modelsOpen && open)
      modelControl.current?.focus();
    previousView.current = modelsOpen;
  }, [modelsOpen, open]);
  const current = models.find((model) => model.id === value);
  const currentEngine = harnessOptions.find(
    (option) => option.value === harnessValue,
  );
  const levels = reasoningOptions.filter((option) => option.value !== "");
  const reasoning = reasoningOptions.find(
    (option) => option.value === reasoningValue,
  );
  const resetValue =
    defaultReasoningValue ??
    (reasoningOptions.some((option) => option.value === "")
      ? ""
      : (levels[0]?.value ?? ""));
  const groups = new Map<string, ChatModelOption[]>();
  const sources = new Map<string, ChatModelOption>();
  for (const model of models) {
    const key = model.providerId ?? model.provider;
    sources.set(key, model);
    if (!query.trim() && source && source !== key) continue;
    if (
      !`${model.label} ${model.provider} ${model.id}`
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    )
      continue;
    groups.set(key, [...(groups.get(key) ?? []), model]);
  }
  async function choose(next: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      if (next !== value) await onValueChange(next);
      setModelsOpen(false);
      setQuery("");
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
            setEngineOpen(false);
            setQuery("");
            setSource("");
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
            className={cx(
              "yomni-model-selector-card",
              modelsOpen && "yomni-model-picker-v2 yomni-model-picker-compact",
            )}
            onEscapeKeyDown={(event) => {
              if (modelsOpen) {
                event.preventDefault();
                setModelsOpen(false);
                setQuery("");
              }
            }}
            side="top"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            aria-label={text.choose}
          >
            <PanelTransition view={modelsOpen ? "models" : "controls"}>
              {modelsOpen ? (
                <div
                  className="yomni-model-picker-view"
                  tabIndex={-1}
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
                  <div className="yomni-model-picker-search">
                    <Button
                      variant="quiet"
                      size="icon"
                      aria-label={
                        zh ? "返回模型配置" : "Back to model controls"
                      }
                      title={zh ? "返回模型配置" : "Back to model controls"}
                      onClick={() => {
                        setModelsOpen(false);
                        setQuery("");
                      }}
                    >
                      <ChevronLeft size={14} />
                    </Button>
                    <Search size={14} />
                    <input
                      aria-label={text.search}
                      autoFocus
                      value={query}
                      placeholder={text.search}
                      onChange={(event) => setQuery(event.currentTarget.value)}
                    />
                  </div>
                  <div className="yomni-model-picker-body">
                    <nav
                      className="yomni-model-source-rail"
                      aria-label={zh ? "模型来源" : "Model sources"}
                    >
                      <Tooltip content={zh ? "全部模型" : "All models"}>
                        <button
                          type="button"
                          aria-label={zh ? "全部模型" : "All models"}
                          aria-pressed={!source || !!query.trim()}
                          onClick={() => setSource("")}
                        >
                          <ListFilter size={15} />
                        </button>
                      </Tooltip>
                      {Array.from(sources, ([key, model]) => (
                        <Tooltip key={key} content={model.provider}>
                          <button
                            type="button"
                            aria-label={model.provider}
                            aria-pressed={source === key && !query.trim()}
                            onClick={() => {
                              setSource(key);
                              setQuery("");
                            }}
                          >
                            {model.icon ?? (
                              <ModelBrandIcon
                                model={model.providerBrand ?? model.label}
                                size={15}
                              />
                            )}
                          </button>
                        </Tooltip>
                      ))}
                    </nav>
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
                  </div>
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
                </div>
              ) : (
                <>
                  <div className="yomni-model-card-top">
                    {!!harnessOptions.length && (
                      <DropdownMenu.Root
                        open={engineOpen}
                        onOpenChange={(next) => {
                          setEngineOpen(next);
                          if (next) setModelsOpen(false);
                        }}
                      >
                        <Tooltip
                          content={
                            currentEngine
                              ? `${text.harness} · ${currentEngine.label}`
                              : text.harness
                          }
                        >
                          <DropdownMenu.Trigger asChild>
                            <Button
                              variant="quiet"
                              size="small"
                              className="yomni-model-engine-trigger"
                              aria-label={text.harness}
                              disabled={
                                disabled ||
                                busy ||
                                !onHarnessChange ||
                                harnessOptions.length < 2
                              }
                            >
                              {currentEngine ? (
                                <EngineMark name={currentEngine.label} />
                              ) : (
                                <Cpu size={15} />
                              )}
                              <ChevronDown size={9} />
                            </Button>
                          </DropdownMenu.Trigger>
                        </Tooltip>
                        <DropdownMenu.Portal container={portal ?? undefined}>
                          <DropdownMenu.Content
                            className="yomni-model-engine-menu"
                            side="left"
                            align="start"
                            sideOffset={8}
                            collisionPadding={12}
                            aria-label={text.harness}
                          >
                            <DropdownMenu.RadioGroup
                              value={harnessValue ?? ""}
                              onValueChange={(next) => onHarnessChange?.(next)}
                            >
                              {harnessOptions.map((option) => (
                                <DropdownMenu.RadioItem
                                  key={option.value}
                                  value={option.value}
                                  className="yomni-model-engine-item"
                                >
                                  <EngineMark name={option.label} />
                                  <span>{option.label}</span>
                                  <DropdownMenu.ItemIndicator>
                                    <Check size={12} />
                                  </DropdownMenu.ItemIndicator>
                                </DropdownMenu.RadioItem>
                              ))}
                            </DropdownMenu.RadioGroup>
                          </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                      </DropdownMenu.Root>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setModelsOpen(true);
                        setEngineOpen(false);
                      }}
                      ref={modelControl}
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

                    {reasoningOptions.length > 0 ? (
                      <Button
                        variant="quiet"
                        size="icon"
                        aria-label={zh ? "恢复默认思考强度" : "Reset reasoning"}
                        title={zh ? "恢复默认思考强度" : "Reset reasoning"}
                        disabled={
                          disabled || busy || reasoningValue === resetValue
                        }
                        onClick={() => onReasoningChange?.(resetValue)}
                      >
                        <RotateCcw size={13} />
                      </Button>
                    ) : (
                      <span className="yomni-model-card-spacer" />
                    )}
                  </div>
                  <div className="yomni-model-card-adjustment">
                    {levels.length > 1 && (
                      <ModelEffortSlider
                        key={levels.map((level) => level.value).join(",")}
                        options={levels}
                        value={reasoningValue}
                        label={text.reasoning}
                        valueLabel={reasoning?.label}
                        disabled={disabled || busy || !onReasoningChange}
                        onChange={onReasoningChange}
                      />
                    )}
                    {onFastModeChange && fastMode !== undefined && (
                      <Tooltip content={zh ? "快速模式" : "Fast mode"}>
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
                      </Tooltip>
                    )}
                  </div>
                  {status && (
                    <div role="status" className="yomni-model-status">
                      {status}
                    </div>
                  )}
                </>
              )}
            </PanelTransition>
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
