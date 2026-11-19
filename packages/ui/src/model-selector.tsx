"use client";
import { useRef, useState, type ReactNode } from "react";
import { Popover } from "radix-ui";
import { Brain, Check, ChevronDown, Search, Settings, Cpu } from "./icons.js";
import { Zap } from "lucide-react";
import {
  ModelCapabilities,
  type ModelCapabilitiesProps,
} from "./model-capabilities.js";
import { ModelBrandIcon } from "./model-brand-icon.js";
import { cx, useUi } from "./provider.js";
import { Input } from "./primitives.js";
import { ModelOptionGroup, ModelParameterSelect as Select, ModelButton as Button } from "./model-controls.js";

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
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const zh = locale === "zh";
  const text = {
    model: zh ? "模型" : "Model",
    choose: zh ? "选择模型" : "Choose model",
    search: zh ? "搜索模型" : "Search models",
    reasoning: zh ? "思考" : "Reasoning",
    harness: zh ? "运行引擎" : "Runtime",
    settings: zh ? "模型设置" : "Model settings",
    ...labels,
  };
  const current = models.find((item) => item.id === value);
  const providers = new Map(
    models.map((item) => [item.providerId ?? item.provider, item.provider]),
  );
  const groups = new Map<string, ChatModelOption[]>();
  for (const item of models) {
    const key = item.providerId ?? item.provider;
    if (provider && key !== provider) continue;
    if (
      !`${item.label} ${item.id} ${item.provider}`
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    )
      continue;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  async function choose(next: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      if (next !== value) await onValueChange(next);
      setOpen(false);
    } catch {
      /* The caller supplies a localized, actionable status. */
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const reasoning = reasoningOptions.find(
    (option) => option.value === reasoningValue,
  );
  const defaults = reasoningOptions.filter((option) => option.value === "");
  const levels = reasoningOptions.filter((option) => option.value !== "");
  return (
    <div className={cx("yomni-model-controls", className)}>
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setQuery("");
            setProvider("");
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
              <ModelBrandIcon model={current?.label ?? ""} size={15} />
            )}
            <span>{current?.label ?? text.choose}</span>
            <ChevronDown size={12} />
          </Button>
        </Popover.Trigger>
        <Popover.Portal container={portal ?? undefined}>
          <Popover.Content
            className="yomni-model-picker-v2"
            side="top"
            align="start"
            sideOffset={8}
            collisionPadding={12}
            aria-label={text.choose}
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
                (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) %
                  rows.length
              ]?.focus();
            }}
          >
            <Input
              label={text.search}
              hideLabel
              autoFocus
              leftIcon={<Search size={14} />}
              placeholder={text.search}
              value={query}
              onChange={setQuery}
            />
            {providers.size > 1 && (
              <div className="yomni-model-provider-filter">
                <Select
                  label={zh ? "连接" : "Connection"}
                  value={provider}
                  onValueChange={setProvider}
                  options={[
                    { value: "", label: zh ? "全部连接" : "All connections" },
                    ...Array.from(providers, ([value, label]) => ({
                      value,
                      label,
                    })),
                  ]}
                />
              </div>
            )}
            <div
              className="yomni-model-picker-list"
              ref={list}
              aria-busy={busy}
            >
              {Array.from(groups, ([key, items]) => (
                <section key={key} aria-label={items[0]?.provider}>
                  <h4>{items[0]?.provider}</h4>
                  {items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="picker-model"
                      disabled={disabled || busy || item.disabled}
                      aria-pressed={item.id === value}
                      onClick={() => void choose(item.id)}
                    >
                      {item.icon ?? (
                        <ModelBrandIcon model={item.label} size={16} />
                      )}
                      <span className="yomni-model-choice-name">
                        {item.label}
                      </span>
                      <span className="yomni-model-choice-capabilities">
                        {item.badges ??
                          (item.capabilities && (
                            <ModelCapabilities {...item.capabilities} />
                          ))}
                      </span>
                      <span className="yomni-model-check">
                        {item.id === value && <Check size={14} />}
                      </span>
                    </button>
                  ))}
                </section>
              ))}
              {!groups.size && (
                <div className="yomni-model-empty">
                  {zh ? "没有匹配的模型" : "No matching models"}
                </div>
              )}
            </div>
            {status && (
              <div role="status" className="yomni-model-status">
                {status}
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
                <Settings size={14} />
                {text.settings}
              </Button>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {(reasoningOptions.length > 0 ||
        onFastModeChange ||
        harnessOptions.length > 0) && (
        <Popover.Root>
          <Popover.Trigger asChild>
            <Button
              variant="quiet"
              size="small"
              disabled={disabled || busy}
              className="yomni-model-parameters-trigger"
              aria-label={
                reasoningOptions.length ? text.reasoning : text.harness
              }
            >
              {reasoningOptions.length ? (
                <Brain size={14} />
              ) : (
                <Cpu size={14} />
              )}
              <span>
                {reasoningOptions.length
                  ? (reasoning?.label ?? text.reasoning)
                  : text.harness}
              </span>
              <ChevronDown size={12} />
            </Button>
          </Popover.Trigger>
          <Popover.Portal container={portal ?? undefined}>
            <Popover.Content
              className="yomni-model-parameters"
              side="top"
              align="start"
              sideOffset={8}
              collisionPadding={12}
            >
              {!!reasoningOptions.length && (
                <section>
                  <header>
                    <span>{text.reasoning}</span>
                    {defaults.map((option) => (
                      <Button
                        key={option.value}
                        size="small"
                        variant="quiet"
                        aria-pressed={reasoningValue === ""}
                        onClick={() => onReasoningChange?.("")}
                      >
                        {option.label}
                      </Button>
                    ))}
                  </header>
                  <ModelOptionGroup
                    label={text.reasoning}
                    value={reasoningValue ?? ""}
                    options={levels}
                    disabled={disabled}
                    onValueChange={(next) => onReasoningChange?.(next)}
                  />
                </section>
              )}
              {onFastModeChange && (
                <section>
                  <header>
                    <span>
                      <Zap size={14} />
                      {zh ? "速度" : "Speed"}
                    </span>
                  </header>
                  <ModelOptionGroup
                    label={zh ? "速度" : "Speed"}
                    value={fastMode ? "fast" : "standard"}
                    disabled={disabled}
                    options={[
                      { value: "standard", label: zh ? "标准" : "Standard" },
                      { value: "fast", label: zh ? "快速" : "Fast" },
                    ]}
                    onValueChange={(next) => onFastModeChange(next === "fast")}
                  />
                </section>
              )}
              {!!harnessOptions.length && (
                <section>
                  <header>
                    <span>
                      <Cpu size={14} />
                      {text.harness}
                    </span>
                  </header>
                  <Select
                    label={text.harness}
                    value={harnessValue ?? ""}
                    options={[...harnessOptions]}
                    disabled={disabled || !onHarnessChange}
                    onValueChange={(next) => onHarnessChange?.(next)}
                  />
                </section>
              )}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
      {onFastModeChange && (
        <Button
          variant="quiet"
          size="small"
          disabled={disabled}
          aria-pressed={!!fastMode}
          aria-label={zh ? "快速模式" : "Fast mode"}
          className="yomni-model-fast-trigger"
          onClick={() => onFastModeChange(!fastMode)}
        >
          <Zap size={13} />
          <span>
            {fastMode ? (zh ? "快速" : "Fast") : zh ? "标准" : "Standard"}
          </span>
        </Button>
      )}
      {!open && status && (
        <span role="status" className="yomni-model-status">
          {status}
        </span>
      )}
    </div>
  );
}
