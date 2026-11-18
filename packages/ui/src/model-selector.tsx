"use client";
import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Brain,
  Check,
  ChevronDown,
  ImageIcon,
  Search,
  ChevronRight,
  Settings,
} from "./icons.js";
import { Popover } from "radix-ui";
import {
  ModelCapabilities,
  type ModelCapabilitiesProps,
  ModelCapabilityDetails,
} from "./model-capabilities.js";
import { ModelBrandIcon } from "./model-brand-icon.js";
import { Zap } from "lucide-react";
import { Tooltip } from "./tooltip.js";
import { MenuSurface } from "./menu.js";
import { cx } from "./provider.js";

export interface ChatModelOption {
  id: string;
  label: string;
  provider: string;
  sourceId?: string;
  quota?:
    | import("@yomni/contracts/model-profiles").ModelQuotaSummary
    | undefined;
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
  labels?: Partial<{
    dialog: string;
    model: string;
    reasoning: string;
    harness: string;
    search: string;
    settings: string;
    choose: string;
  }>;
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
  locale = "zh",
  className,
  labels,
  status,
}: ModelSelectorProps) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const [placement, setPlacement] = useState<"left" | "right" | "inset">(
    "left",
  );
  useLayoutEffect(() => {
    if (!open || !configOpen || !panel.current) return;
    const element = panel.current;
    const clippingParents: Element[] = [];
    for (let node: Element | null = element; node; ) {
      const tree = node.getRootNode();
      node =
        node.parentElement ?? (tree instanceof ShadowRoot ? tree.host : null);
      if (
        node &&
        /hidden|clip|auto|scroll/.test(getComputedStyle(node).overflowX)
      )
        clippingParents.push(node);
    }
    const layout = () => {
      const bounds = element.getBoundingClientRect();
      const clips = clippingParents.map((parent) =>
        parent.getBoundingClientRect(),
      );
      const left = Math.max(0, ...clips.map((clip) => clip.left));
      const right = Math.min(
        window.innerWidth,
        ...clips.map((clip) => clip.right),
      );
      setPlacement(
        bounds.left - left >= 254
          ? "left"
          : right - bounds.right >= 254
            ? "right"
            : "inset",
      );
    };
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(element);
    for (const parent of clippingParents) observer.observe(parent);
    window.addEventListener("resize", layout);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", layout);
    };
  }, [open, configOpen]);
  const [provider, setProvider] = useState("");
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const providers = new Map(
    models.map((item) => [item.sourceId ?? item.provider, item.provider]),
  );
  const groups = new Map<string, ChatModelOption[]>();
  const groupsWithOtherModels = new Set(
    models
      .filter((item) => !item.capabilities?.reasoning)
      .map((item) => item.sourceId ?? item.provider),
  );
  const search = query.trim().toLowerCase();
  for (const model of models) {
    const key = model.sourceId ?? model.provider;
    if (provider && key !== provider) continue;
    if (
      ![model.label, model.id, model.provider]
        .join(" ")
        .toLowerCase()
        .includes(search)
    )
      continue;
    const group = groups.get(key);
    if (group) group.push(model);
    else groups.set(key, [model]);
  }
  const current = models.find((item) => item.id === value);
  const currentHarness = harnessOptions.find(
    (item) => item.value === (harnessValue ?? ""),
  );
  const currentReasoning = reasoningOptions.find(
    (item) => item.value === reasoningValue,
  );
  const zh = locale !== "en";
  const text = {
    dialog: zh ? "模型配置" : "Model configuration",
    model: zh ? "模型" : "Model",
    reasoning: zh ? "思考等级" : "Reasoning",
    harness: zh ? "运行方式" : "Runtime",
    search: zh ? "搜索模型" : "Search models",
    settings: zh ? "模型设置" : "Model settings",
    choose: zh ? "选择模型" : "Choose model",
    ...labels,
  };
  useEffect(() => {
    if (!open) return;
    root.current
      ?.querySelector(".picker-model[aria-pressed=true]")
      ?.scrollIntoView({ block: "nearest" });
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !root.current?.querySelector(".picker-choices")
      ) {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const selectModel = async (next: string) => {
    setBusy(true);
    try {
      if (next !== value) await onValueChange(next);
      setConfigOpen(true);
    } catch {
      /* The caller supplies a localized status message. */
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className={cx("yomni-model-selector", "model-menu", className)}
      ref={root}
    >
      <Tooltip
        content={[
          current?.label ?? text.choose,
          currentHarness?.label,
          currentReasoning?.label,
          fastMode && (zh ? "快速模式" : "Fast mode"),
        ]
          .filter(Boolean)
          .join(" · ")}
      >
        <button
          ref={trigger}
          type="button"
          className="yomni-model-selector-trigger model-menu-trigger"
          disabled={disabled || busy}
          aria-label={
            labels?.dialog ??
            (zh ? "选择模型和思考等级" : "Choose model and reasoning")
          }
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            setConfigOpen(false);
            setProvider("");
            setQuery("");
            setOpen(!open);
          }}
        >
          <span className="yomni-model-selector-icon">
            {current?.icon ?? <Brain size={15} />}
          </span>
          <span className="yomni-model-selector-name selected-model">
            {current?.label ?? text.choose}
          </span>
          {!!reasoningOptions.length && (
            <>
              <span className="picker-trigger-dot" aria-hidden>
                ·
              </span>
              <span className="yomni-model-selector-reasoning-label">
                {currentReasoning?.label ?? (zh ? "默认" : "Default")}
              </span>
            </>
          )}
          {fastMode && (
            <span aria-label={zh ? "快速模式" : "Fast mode"}>ϟ</span>
          )}
          <ChevronDown className="yomni-model-selector-chevron" size={13} />
        </button>
      </Tooltip>
      {open && (
        <MenuSurface
          ref={panel}
          className="yomni-model-selector-popover model-popover"
          role="dialog"
          aria-label={text.dialog}
        >
          <div className="picker-toolbar">
            <Search size={14} />
            <input
              autoFocus
              className="yomni-model-selector-search"
              aria-label={text.search}
              placeholder={text.search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {providers.size > 1 && (
              <PickerChoice
                label={zh ? "供应商" : "Provider"}
                value={provider}
                options={[
                  { value: "", label: zh ? "全部供应商" : "All providers" },
                  ...Array.from(providers, ([value, label]) => ({
                    value,
                    label,
                  })),
                ]}
                onChange={setProvider}
                side="bottom"
              />
            )}
          </div>
          <div className="picker-list">
            {[...groups].map(([name, items]) => {
              const quota = items[0]?.quota;
              const fresh =
                quota &&
                Date.now() - quota.observedAt < 15 * 60_000 &&
                (!quota.resetsAt || quota.resetsAt > Date.now());
              const expanded =
                !!search || !!provider || !collapsed.includes(name);
              return (
                <section key={name}>
                  <button
                    type="button"
                    className="picker-group"
                    aria-expanded={expanded}
                    disabled={!!search || !!provider}
                    onClick={() =>
                      setCollapsed((old) =>
                        old.includes(name)
                          ? old.filter((key) => key !== name)
                          : [...old, name],
                      )
                    }
                  >
                    {expanded ? (
                      <ChevronDown size={12} />
                    ) : (
                      <ChevronRight size={12} />
                    )}{" "}
                    <ModelBrandIcon
                      model={
                        items[0]?.providerBrand ?? items[0]?.provider ?? ""
                      }
                      size={14}
                    />
                    {items[0]?.provider}
                    {fresh && (
                      <span className="picker-group-quota">
                        {quota.minutes === 10080
                          ? zh
                            ? "周剩余"
                            : "Weekly remaining"
                          : zh
                            ? "剩余"
                            : "Remaining"}{" "}
                        {Math.round(quota.remainingPercent)}%
                      </span>
                    )}
                  </button>
                  {expanded &&
                    items.map((item) => (
                      <div key={item.id} className="picker-entry">
                        <Tooltip
                          side="right"
                          align="start"
                          content={
                            <div className="picker-model-details">
                              <strong>{item.label}</strong>
                              <ModelCapabilityDetails.Provider value={true}>
                                {item.capabilities && (
                                  <ModelCapabilities {...item.capabilities} />
                                )}
                                {item.badges}
                              </ModelCapabilityDetails.Provider>
                            </div>
                          }
                        >
                          <button
                            type="button"
                            className="picker-model"
                            aria-pressed={value === item.id}
                            disabled={busy || item.disabled}
                            onClick={() => void selectModel(item.id)}
                          >
                            <span className="picker-model-name">
                              {item.label}
                            </span>
                            <CapabilitySummary
                              capabilities={item.capabilities}
                              showReasoning={groupsWithOtherModels.has(name)}
                              zh={zh}
                            />
                            <span
                              className="picker-check-slot"
                              aria-hidden="true"
                            >
                              {value === item.id && <Check size={14} />}
                            </span>
                          </button>
                        </Tooltip>
                      </div>
                    ))}
                </section>
              );
            })}
            {!groups.size && (
              <p>{zh ? "没有匹配的模型" : "No matching models"}</p>
            )}
          </div>
          {status}
          {configOpen && current && (
            <section
              className="picker-config-flyout"
              data-side={placement}
              aria-label={current.label}
            >
              <header>
                <strong>{current.label}</strong>
                <button
                  type="button"
                  aria-label={zh ? "关闭模型配置" : "Close model configuration"}
                  onClick={() => setConfigOpen(false)}
                >
                  ×
                </button>
              </header>
              <div className="picker-config-meta">
                {[
                  current.provider,
                  current.capabilities?.contextWindow &&
                    (zh
                      ? `上下文 ${current.capabilities.contextWindow.toLocaleString()}`
                      : `${current.capabilities.contextWindow.toLocaleString()} context`),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
              {(reasoningOptions.length > 0 ||
                (fastMode !== undefined && onFastModeChange)) && (
                <div className="picker-config-effort">
                  {!!reasoningOptions.length && (
                    <div>
                      <span>{text.reasoning}</span>
                      <strong>{currentReasoning?.label}</strong>
                    </div>
                  )}
                  <div className="picker-effort-line">
                    {!!reasoningOptions.length && (
                      <span className="picker-scale">
                        <span className="picker-scale-track" aria-hidden="true">
                          {reasoningOptions.map((option) => (
                            <i key={option.value} />
                          ))}
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={Math.max(0, reasoningOptions.length - 1)}
                          step={1}
                          value={Math.max(
                            0,
                            reasoningOptions.findIndex(
                              (option) => option.value === reasoningValue,
                            ),
                          )}
                          disabled={
                            reasoningOptions.length < 2 || !onReasoningChange
                          }
                          aria-label={text.reasoning}
                          aria-valuetext={currentReasoning?.label}
                          onChange={(event) => {
                            const option =
                              reasoningOptions[Number(event.target.value)];
                            if (option) onReasoningChange?.(option.value);
                          }}
                        />
                      </span>
                    )}
                    {fastMode !== undefined && onFastModeChange && (
                      <Tooltip content={zh ? "快速模式" : "Fast mode"}>
                        <button
                          type="button"
                          className="picker-fast-bolt"
                          role="switch"
                          aria-label={zh ? "快速模式" : "Fast mode"}
                          aria-checked={fastMode}
                          onClick={() => onFastModeChange(!fastMode)}
                        >
                          <Zap size={15} />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                </div>
              )}
              {harnessOptions.length > 1 && (
                <div
                  className="picker-config-engines"
                  role="group"
                  aria-label={zh ? "执行引擎" : "Execution engine"}
                >
                  <span className="picker-engine-heading">
                    {zh ? "执行引擎" : "Execution engine"}
                  </span>
                  <PickerChoice
                    label={zh ? "执行引擎" : "Execution engine"}
                    options={harnessOptions}
                    value={harnessValue ?? ""}
                    onChange={onHarnessChange}
                    side="bottom"
                  />
                </div>
              )}
            </section>
          )}
          {onSettings && (
            <button
              type="button"
              className="yomni-model-selector-settings"
              onClick={() => {
                close();
                onSettings();
              }}
            >
              <Settings size={14} />
              {text.settings}
            </button>
          )}
        </MenuSurface>
      )}
    </div>
  );
}

function PickerChoice({
  label,
  value,
  options,
  onChange,
  prefix,
  side = "right",
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange?: ((value: string) => void) | undefined;
  prefix?: string;
  side?: "bottom" | "right" | "top";
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={label} disabled={!onChange}>
          {prefix && <span className="picker-control-label">{prefix}</span>}
          {options.find((item) => item.value === value)?.label ?? label}
          {side !== "right" ? (
            <ChevronDown size={13} />
          ) : (
            <ChevronRight size={13} />
          )}
        </button>
      </Popover.Trigger>
      <Popover.Content
        className="picker-choices"
        aria-label={label}
        side={side}
        align="end"
        sideOffset={6}
        collisionPadding={8}
      >
        {options.map((item) => (
          <button
            type="button"
            aria-pressed={item.value === value}
            key={item.value}
            onClick={() => {
              onChange?.(item.value);
              setOpen(false);
            }}
          >
            {item.label}
            {item.value === value && <Check size={13} />}
          </button>
        ))}
      </Popover.Content>
    </Popover.Root>
  );
}

function CapabilitySummary({
  capabilities,
  showReasoning,
  zh,
}: {
  capabilities: ModelCapabilitiesProps | undefined;
  showReasoning: boolean;
  zh: boolean;
}) {
  const vision = capabilities?.input?.some(
    (mode) => mode === "image" || mode.startsWith("image/"),
  );
  const reasoning = showReasoning && capabilities?.reasoning;
  if (!vision && !reasoning) return null;
  return (
    <span className="picker-capability-summary" aria-hidden="true">
      <span className="picker-capability-copy">
        {reasoning && <span>{zh ? "推理" : "Reasoning"}</span>}
        {vision && <ImageIcon size={14} aria-hidden="true" />}
      </span>
    </span>
  );
}
