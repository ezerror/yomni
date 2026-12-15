"use client";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { DropdownMenu, Popover, Toolbar } from "radix-ui";
import { Check, ChevronDown, RotateCcw, Search, Settings } from "./icons.js";
import { Menu } from "./menu.js";
import { Signal, LayoutGrid, LoaderCircle, Pi, Zap } from "lucide-react";
import { YomniLogo } from "./yomni-logo.js";
import {
  ModelCapabilityDetails,
  type ModelCapabilitiesProps,
} from "./model-capabilities.js";
import { ModelBrandIcon } from "./model-brand-icon.js";
import { Tooltip } from "./tooltip.js";
import { cx, useUi } from "./provider.js";
import { Button, Input } from "./primitives.js";
import { ModelEffortSlider } from "./model-effort-slider.js";
import type { ModelLifecycle } from "@yomni/contracts/model-profiles";

function EngineMark({ name }: { name: string }) {
  if (name.toLowerCase() === "yomni")
    return <YomniLogo width={14} height={14} />;
  if (name.toLowerCase() === "pi")
    return <Pi size={14} className="yomni-engine-pi" />;
  const brand = /^(Codex|Codex CLI)$/i.test(name)
    ? "OpenAI"
    : name === "Claude Code"
      ? "Anthropic"
      : name;
  return <ModelBrandIcon model={brand} size={14} />;
}

interface Option {
  value: string;
  label: string;
}

export interface ChatModelOption {
  id: string;
  /** The exact model ID before the connection is applied. */
  modelId?: string;
  label: string;
  provider: string;
  providerId?: string;
  sourceKind?: string;
  icon?: ReactNode;
  providerBrand?: string;
  badges?: ReactNode;
  capabilities?: ModelCapabilitiesProps;
  disabled?: boolean;
  lifecycle?: ModelLifecycle;
}

export interface ModelSelectorProps {
  models: readonly ChatModelOption[];
  value: string;
  onValueChange: (value: string) => void | Promise<void>;
  reasoningOptions?: readonly Option[];
  reasoningValue?: string;
  defaultReasoningValue?: string | undefined;
  onReasoningChange?: (value: string) => void;
  harnessOptions?: readonly (Option & { mode?: "direct" | "compatible" })[];
  harnessValue?: string;
  onHarnessChange?: ((value: string) => void) | undefined;
  fastMode?: boolean | undefined;
  onFastModeChange?: (enabled: boolean) => void;
  onSettings?: () => void;
  disabled?: boolean;
  locale?: "zh" | "en";
  nextTurn?: boolean;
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
  inline?: boolean;
  showRuntime?: boolean;
  separateReasoning?: boolean;
  closeOnSelect?: boolean;
  onPendingChange?: ((pending: boolean) => void) | undefined;
}

function capabilityDetails(
  info: ModelCapabilitiesProps | undefined,
  zh: boolean,
) {
  if (!info) return "";
  const inputs: Record<string, string> = zh
    ? { text: "文本", image: "图片", audio: "音频", video: "视频", pdf: "PDF" }
    : {
        text: "Text",
        image: "Image",
        audio: "Audio",
        video: "Video",
        pdf: "PDF",
      };
  return [
    info.reasoning && (zh ? "推理" : "Reasoning"),
    ...(info.input ?? []).map(
      (input) =>
        inputs[input === "application/pdf" ? "pdf" : input.split("/")[0]!] ??
        input,
    ),
    info.tools && (zh ? "工具调用" : "Tool calls"),
    info.contextWindow &&
      `${zh ? "上下文" : "Context"} ${info.contextWindow.toLocaleString()} tokens`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function modelLifecycleLabel(
  lifecycle: ModelLifecycle | undefined,
  zh: boolean,
) {
  if (!lifecycle) return undefined;
  if (lifecycle.state === "retired") return zh ? "已退役" : "Retired";
  if (lifecycle.state === "retirement-due")
    return zh ? "已到退役日" : "Retirement date reached";
  return zh
    ? `计划于 ${lifecycle.retirementDate} 退役`
    : `Retires ${lifecycle.retirementDate}`;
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
  locale,
  nextTurn,
  className,
  labels,
  status,
  inline = false,
  showRuntime = true,
  separateReasoning = false,
  closeOnSelect = false,
  onPendingChange,
}: ModelSelectorProps) {
  const { portal, externalPortal, locale: themeLocale } = useUi();
  const zh = locale ? locale === "zh" : themeLocale !== "en";
  const text = {
    choose: zh ? "模型与思考" : "Model and reasoning",
    model: zh ? "模型" : "Model",
    search: zh ? "搜索模型或连接" : "Search models or connections",
    reasoning: zh ? "思考强度" : "Reasoning",
    harness: zh ? "运行引擎" : "Runtime",
    settings: zh ? "模型设置" : "Model settings",
    ...labels,
  };
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const [pendingModel, setPendingModel] = useState<string | null>(null);
  const [selectionError, setSelectionError] = useState(false);
  const pending = useRef(false);
  const surface = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const reasonTrigger = useRef<HTMLButtonElement>(null);
  const effortGroup = useId();
  const current = models.find((model) => model.id === value);
  const replacementId = current?.lifecycle?.replacementModel;
  const replacement =
    replacementId &&
    models.find(
      (model) =>
        model.modelId === replacementId &&
        model.providerId === current?.providerId &&
        !model.disabled &&
        model.lifecycle?.state !== "retired",
    );
  const selectedEngine = harnessOptions.find(
    (option) => option.value === harnessValue,
  );
  const missingEngine = Boolean(harnessValue && !selectedEngine);
  const currentEngine =
    selectedEngine ??
    (missingEngine
      ? {
          value: harnessValue!,
          label: zh ? "引擎不可用" : "Runtime unavailable",
          mode: undefined,
        }
      : harnessOptions.length === 1
        ? harnessOptions[0]
        : undefined);
  const levels = reasoningOptions.filter((option) => option.value !== "");
  const visibleRuntime = showRuntime ? currentEngine : undefined;
  const reasoning = reasoningOptions.find(
    (option) => option.value === reasoningValue,
  );
  const follow = reasoningOptions.find((option) => option.value === "");
  const resetValue = defaultReasoningValue ?? follow?.value;
  const canReason =
    current?.capabilities?.reasoning !== false &&
    levels.some((level) => level.value !== "none") &&
    !!onReasoningChange;
  const canAdjust = canReason && reasoningOptions.length > 1;
  const hasFast = fastMode !== undefined && !!onFastModeChange;
  const fastModeLabel = zh ? "快速模式" : "Fast mode";
  const busy = pendingModel !== null;
  const term = query.trim().toLocaleLowerCase();
  const sources = new Map(
    models.map((model) => [model.providerId ?? model.provider, model]),
  );
  // Searching temporarily shows all connections. Keep the browsed connection for Escape.
  const activeSource = !term && sources.has(source) ? source : "";
  const groups = new Map<string, ChatModelOption[]>();
  for (const model of replacement
    ? [replacement, ...models.filter((item) => item !== replacement)]
    : models) {
    const sourceId = model.providerId ?? model.provider;
    if (activeSource && sourceId !== activeSource) continue;
    if (
      term &&
      ![
        model.label,
        model.modelId ?? model.id,
        model.provider,
        model.sourceKind,
      ].some((part) => part?.toLocaleLowerCase().includes(term))
    )
      continue;
    const group = groups.get(sourceId);
    if (group) group.push(model);
    else groups.set(sourceId, [model]);
  }
  function show(next: boolean) {
    setOpen(next);
    if (!next) {
      setQuery("");
      setSource("");
      setReasoningOpen(false);
      setSelectionError(false);
    }
  }
  useEffect(() => {
    if (!inline) return;
    const firstControl =
      search.current ??
      results.current?.querySelector<HTMLButtonElement>(
        ".picker-model:not(:disabled)",
      ) ??
      surface.current;
    firstControl?.focus({ preventScroll: true });
  }, [inline]);
  useEffect(() => {
    if (!open && !inline) return;
    // A row's capability tooltip is also a dismissable layer. Give the focused
    // picker its Escape action, while letting separately portalled choice menus close first.
    const owner = surface.current?.ownerDocument.defaultView;
    const escape = (event: globalThis.KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        !surface.current ||
        !event.composedPath().includes(surface.current)
      )
        return;
      if (inline && !reasoningOpen && !query) return;
      event.preventDefault();
      event.stopPropagation();
      if (reasoningOpen) {
        setReasoningOpen(false);
        reasonTrigger.current?.focus();
      } else if (query) {
        setQuery("");
        search.current?.focus();
      } else show(false);
    };
    owner?.addEventListener("keydown", escape, true);
    return () => owner?.removeEventListener("keydown", escape, true);
  }, [open, inline, reasoningOpen, query]);
  async function choose(id: string) {
    if (
      pending.current ||
      disabled ||
      models.find((model) => model.id === id)?.lifecycle?.state === "retired"
    )
      return;
    pending.current = true;
    setPendingModel(id);
    onPendingChange?.(true);
    setSelectionError(false);
    try {
      if (id !== value) await onValueChange(id);
      if (closeOnSelect && !inline) show(false);
      else setReasoningOpen(false);
    } catch {
      setSelectionError(true);
    } finally {
      pending.current = false;
      setPendingModel(null);
      onPendingChange?.(false);
    }
  }
  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || busy) return;
    const fromSearch = event.target === search.current;
    if (fromSearch && event.key === "Enter") {
      const first = results.current?.querySelector<HTMLButtonElement>(
        ".picker-model:not(:disabled)",
      );
      if (first) {
        event.preventDefault();
        first.click();
      }
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    if (fromSearch && (event.key === "Home" || event.key === "End")) return;
    const rows = Array.from(
      results.current?.querySelectorAll<HTMLButtonElement>(
        ".picker-model:not(:disabled)",
      ) ?? [],
    );
    if (!rows.length) return;
    const index = rows.indexOf(event.target as HTMLButtonElement);
    if (!fromSearch && index < 0) return;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? rows.length - 1
          : index < 0
            ? event.key === "ArrowDown"
              ? 0
              : rows.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) %
              rows.length;
    event.preventDefault();
    rows[next]?.focus();
  }
  function modelRow(model: ChatModelOption) {
    const lifecycle = modelLifecycleLabel(model.lifecycle, zh);
    const details =
      capabilityDetails(model.capabilities, zh) ||
      (model.badges && (
        <ModelCapabilityDetails.Provider value>
          {model.badges}
        </ModelCapabilityDetails.Provider>
      ));
    const button = (
      <Button
        key={model.id}
        variant="quiet"
        size="small"
        className="picker-model"
        data-model-id={model.id}
        aria-label={[model.label, model.provider, lifecycle]
          .filter(Boolean)
          .join(" · ")}
        aria-pressed={model.id === value}
        aria-disabled={busy || undefined}
        disabled={
          disabled || model.disabled || model.lifecycle?.state === "retired"
        }
        onClick={() => void choose(model.id)}
      >
        {model.icon ?? <ModelBrandIcon model={model.label} size={15} />}
        <span className="yomni-picker-model-name">{model.label}</span>
        {lifecycle && (
          <span className="yomni-picker-source-name">{lifecycle}</span>
        )}
        {pendingModel === model.id ? (
          <LoaderCircle size={13} className="yomni-spin" />
        ) : (
          <Check size={13} className="yomni-picker-check" aria-hidden />
        )}
      </Button>
    );
    return (
      <Tooltip
        key={model.id}
        side="left"
        delay={500}
        content={
          <span className="picker-model-details">
            <strong>{model.label}</strong>
            {details}
          </span>
        }
      >
        {button}
      </Tooltip>
    );
  }

  const runtimeName = currentEngine && (
    <>
      <EngineMark name={currentEngine.label} />
      <strong className="yomni-picker-runtime-name">
        {currentEngine.label}
      </strong>
      {currentEngine.mode && (
        <span className="yomni-picker-route">
          {routeLabel(currentEngine.mode)}
        </span>
      )}
    </>
  );
  const sourceLabel = zh ? "模型来源" : "Model sources";
  function routeLabel(mode: "direct" | "compatible") {
    return mode === "direct"
      ? zh
        ? "直连"
        : "Direct"
      : zh
        ? "兼容"
        : "Compatibility";
  }
  const searchControls = (
    <div className="yomni-model-picker-search">
      <Search size={15} aria-hidden />
      <Input
        ref={search}
        label={text.search}
        hideLabel
        aria-label={text.search}
        placeholder={text.search}
        value={query}
        onChange={setQuery}
        onKeyDown={navigate}
      />
      {onSettings && !inline && (
        <Button
          size="icon"
          variant="quiet"
          title={text.settings}
          aria-label={text.settings}
          onClick={() => {
            show(false);
            onSettings();
          }}
        >
          <Settings size={14} />
        </Button>
      )}
    </div>
  );
  const modelResults = (
    <div
      ref={results}
      className="yomni-picker-results"
      onKeyDown={navigate}
      aria-busy={busy}
    >
      {Array.from(groups, ([key, entries]) => {
        const connection = sources.get(key)!;
        return (
          <section
            key={key}
            className="yomni-picker-model-group"
            aria-label={connection.provider}
          >
            <div className="yomni-picker-group-heading">
              <span>{connection.provider}</span>
            </div>
            {entries.map(modelRow)}
          </section>
        );
      })}
      {!groups.size && (
        <div className="yomni-model-empty" role="status">
          {zh ? "没有匹配的模型" : "No matching models"}
        </div>
      )}
    </div>
  );
  const contents = (
    <>
      {searchControls}
      <div
        className="yomni-model-picker-body"
        data-single-source={sources.size <= 1 || undefined}
      >
        {sources.size > 1 && (
          <Toolbar.Root
            className="yomni-model-source-rail"
            orientation="vertical"
            aria-label={sourceLabel}
            loop
          >
            {[
              {
                id: "",
                name: zh ? "全部来源" : "All sources",
                icon: <LayoutGrid size={15} />,
              },
              ...Array.from(sources, ([id, model]) => ({
                id,
                name: model.provider,
                icon: (
                  <ModelBrandIcon
                    model={model.providerBrand ?? model.provider}
                    size={16}
                  />
                ),
              })),
            ].map(({ id, name, icon }) => (
              <Tooltip key={id} content={name} side="right">
                <Toolbar.Button asChild>
                  <Button
                    size="icon"
                    variant="quiet"
                    aria-label={name}
                    aria-pressed={id === activeSource}
                    onClick={() => {
                      setSource(id);
                      setQuery("");
                      results.current?.scrollTo(0, 0);
                    }}
                  >
                    {icon}
                  </Button>
                </Toolbar.Button>
              </Tooltip>
            ))}
          </Toolbar.Root>
        )}
        {modelResults}
      </div>
      {replacementId && !replacement && onSettings && (
        <Button
          size="small"
          variant="quiet"
          onClick={() => {
            show(false);
            onSettings();
          }}
        >
          {zh
            ? `在模型设置启用 ${replacementId}`
            : `Enable ${replacementId} in model settings`}
        </Button>
      )}
      {inline && (canReason || hasFast) && (
        <div className="yomni-picker-inline-options">
          {canReason && (
            <div
              className="yomni-picker-inline-efforts"
              role="radiogroup"
              aria-label={text.reasoning}
            >
              {reasoningOptions.map((option) => (
                <label key={option.value}>
                  <input
                    className="yomni-visually-hidden"
                    type="radio"
                    name={effortGroup}
                    value={option.value}
                    checked={reasoning?.value === option.value}
                    disabled={disabled || busy}
                    onChange={() => onReasoningChange?.(option.value)}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          )}
          {hasFast && (
            <Button
              className="yomni-picker-inline-fast"
              size="small"
              variant="quiet"
              disabled={disabled || busy}
              aria-pressed={fastMode}
              onClick={() => onFastModeChange(!fastMode)}
            >
              <Zap size={14} />
              {fastModeLabel}
            </Button>
          )}
        </div>
      )}
      {!inline && (visibleRuntime || canReason || hasFast) && (
        <div className="yomni-picker-footer">
          <div className="yomni-picker-parameters">
            {visibleRuntime &&
              ((harnessOptions.length > 1 ||
                (missingEngine && harnessOptions.length > 0)) &&
              onHarnessChange ? (
                <DropdownMenu.Root modal={false}>
                  <DropdownMenu.Trigger asChild>
                    <Button
                      size="small"
                      variant="quiet"
                      disabled={disabled || busy}
                      aria-label={text.harness}
                      className="yomni-picker-runtime"
                    >
                      <span className="yomni-picker-field-label">
                        {text.harness}
                      </span>
                      {runtimeName}
                      <ChevronDown size={10} />
                    </Button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal container={portal ?? undefined}>
                    <DropdownMenu.Content
                      className="yomni-model-engine-menu yomni-picker-harnesses"
                      side="top"
                      align="start"
                      sideOffset={5}
                      collisionPadding={8}
                      aria-label={text.harness}
                    >
                      <DropdownMenu.RadioGroup
                        value={visibleRuntime.value}
                        onValueChange={onHarnessChange}
                      >
                        {harnessOptions.map((option) => (
                          <DropdownMenu.RadioItem
                            key={option.value}
                            value={option.value}
                            className="yomni-model-engine-item"
                          >
                            <EngineMark name={option.label} />
                            <span className="yomni-picker-harness-name">
                              {option.label}
                            </span>
                            {option.mode && (
                              <span className="yomni-picker-route">
                                {routeLabel(option.mode)}
                              </span>
                            )}
                            <DropdownMenu.ItemIndicator>
                              <Check size={12} />
                            </DropdownMenu.ItemIndicator>
                          </DropdownMenu.RadioItem>
                        ))}
                      </DropdownMenu.RadioGroup>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              ) : (
                <span className="yomni-picker-runtime">
                  <span className="yomni-picker-field-label">
                    {text.harness}
                  </span>
                  {runtimeName}
                </span>
              ))}
            <div className="yomni-picker-adjustments">
              {hasFast && (
                <Tooltip content={fastModeLabel}>
                  <Button
                    size="icon"
                    variant="quiet"
                    disabled={disabled || busy}
                    aria-label={fastModeLabel}
                    aria-pressed={!!fastMode}
                    onClick={() => onFastModeChange?.(!fastMode)}
                  >
                    <Zap size={14} />
                  </Button>
                </Tooltip>
              )}
              {canReason &&
                (canAdjust ? (
                  <Button
                    ref={reasonTrigger}
                    size="small"
                    variant="quiet"
                    className="yomni-picker-reasoning"
                    disabled={disabled || busy}
                    aria-label={text.reasoning}
                    aria-expanded={reasoningOpen}
                    onClick={() => setReasoningOpen(!reasoningOpen)}
                  >
                    <span className="yomni-picker-field-label">
                      {zh ? "思考" : "Reasoning"}
                    </span>
                    <strong>{reasoning?.label ?? "—"}</strong>
                    <ChevronDown size={10} />
                  </Button>
                ) : (
                  <span className="yomni-picker-reasoning">
                    <span className="yomni-picker-field-label">
                      {zh ? "思考" : "Reasoning"}
                    </span>
                    <strong>{levels[0]?.label}</strong>
                  </span>
                ))}
            </div>
          </div>
          {canAdjust && reasoningOpen && (
            <div className="yomni-picker-effort">
              <div className="yomni-picker-effort-rail">
                {!reasoning ? (
                  <Menu
                    label={text.reasoning}
                    size="compact"
                    disabled={disabled || busy}
                    triggerContent={zh ? "选择思考等级" : "Choose reasoning effort"}
                    items={levels.map((option) => ({
                      label: option.label,
                      onSelect: () => onReasoningChange?.(option.value),
                    }))}
                  />
                ) : levels.length > 1 ? (
                  <ModelEffortSlider
                    options={levels}
                    value={reasoningValue}
                    valueLabel={reasoning?.label}
                    label={text.reasoning}
                    disabled={disabled || busy}
                    onChange={onReasoningChange}
                  />
                ) : (
                  <Button
                    size="small"
                    variant="quiet"
                    aria-pressed={reasoningValue === levels[0]!.value}
                    onClick={() => onReasoningChange?.(levels[0]!.value)}
                    disabled={disabled || busy}
                  >
                    {levels[0]!.label}
                  </Button>
                )}
                {resetValue !== undefined && (
                  <Tooltip content={zh ? "恢复默认思考强度" : "Reset reasoning"}>
                    <Button
                      size="icon"
                      variant="quiet"
                      disabled={disabled || busy || reasoningValue === resetValue}
                      aria-label={zh ? "恢复默认思考强度" : "Reset reasoning"}
                      onClick={() => onReasoningChange?.(resetValue)}
                    >
                      <RotateCcw size={13} />
                    </Button>
                  </Tooltip>
                )}
              </div>
              {follow && (
                <Button
                  size="small"
                  variant="quiet"
                  aria-pressed={reasoningValue === follow.value}
                  disabled={disabled || busy}
                  onClick={() => onReasoningChange?.(follow.value)}
                >
                  {follow.label}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {(status || selectionError) && (
        <div role="status" className="yomni-model-status">
          {status ??
            (zh
              ? "无法切换模型，请重试。"
              : "Could not switch models. Try again.")}
        </div>
      )}
    </>
  );
  if (inline)
    return (
      <div
        ref={surface}
        tabIndex={-1}
        className="yomni-model-selector-card yomni-model-picker yomni-model-picker-inline"
      >
        {contents}
      </div>
    );
  return (
    <div
      className={cx(
        "yomni-model-controls yomni-model-controls-compact",
        className,
      )}
    >
      <Popover.Root
        open={open && (!externalPortal || !!portal)}
        onOpenChange={show}
      >
        <Popover.Trigger asChild>
          <Button
            variant="quiet"
            size="small"
            className="yomni-model-trigger"
            disabled={disabled}
            aria-label={text.choose}
          >
            {current?.icon ?? (
              <ModelBrandIcon model={current?.label ?? ""} size={14} />
            )}
            <span className="yomni-picker-trigger-name">
              {current?.label ?? (zh ? "选择模型" : "Choose model")}
            </span>
            {nextTurn && currentEngine ? (
              <span className="yomni-picker-next-turn">
                {zh ? "下一回合" : "Next turn"} · {currentEngine.label}
              </span>
            ) : current &&
              !separateReasoning &&
              (visibleRuntime || (canReason && reasoning)) ? (
              <span className="yomni-picker-trigger-detail">
                {visibleRuntime && <EngineMark name={visibleRuntime.label} />}
                {canReason && reasoning?.label}
              </span>
            ) : null}
            {current?.lifecycle && (
              <span className="yomni-picker-source-name">
                {modelLifecycleLabel(current.lifecycle, zh)}
              </span>
            )}
            {fastMode && <Zap size={12} />}
            <ChevronDown size={11} />
          </Button>
        </Popover.Trigger>
        <Popover.Portal container={portal ?? undefined}>
          <Popover.Content
            ref={surface}
            className="yomni-model-selector-card yomni-model-picker"
            side="top"
            align="end"
            sideOffset={8}
            collisionPadding={10}
            aria-label={text.choose}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              search.current?.focus();
            }}
          >
            {contents}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {separateReasoning && canReason && (
        <Menu
          label={text.reasoning}
          size="compact"
          popupPlacement="above-start"
          disabled={disabled || busy || !canAdjust}
          triggerContent={
            <span className="yomni-effort-trigger">
              <Signal size={15} />
              <span>{reasoning?.label ?? text.reasoning}</span>
              <ChevronDown size={11} />
            </span>
          }
          items={reasoningOptions.map((option) => ({
            label: option.label,
            checked: option.value === reasoning?.value,
            onSelect: () => onReasoningChange?.(option.value),
          }))}
        />
      )}
      {!open && status && (
        <div role="status" className="yomni-model-status">
          {status}
        </div>
      )}
    </div>
  );
}
