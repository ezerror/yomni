"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Settings,
} from "./icons.js";
import { Tooltip } from "./tooltip.js";
import { MenuSurface } from "./menu.js";
import { cx } from "./provider.js";

export interface ChatModelOption {
  id: string;
  label: string;
  provider: string;
  icon?: ReactNode;
  badges?: ReactNode;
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
  const [view, setView] = useState<"root" | "model" | "reasoning" | "harness">(
    "root",
  );
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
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
    harness: "Harness",
    search: zh ? "搜索模型" : "Search models",
    settings: zh ? "设置" : "Settings",
    choose: zh ? "选择模型" : "Choose model",
    ...labels,
  };
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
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
      await onValueChange(next);
      close();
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
            setView("root");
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
          {harnessValue && currentHarness && (
            <>
              <span className="yomni-model-selector-divider" />
              <span>{currentHarness.label}</span>
            </>
          )}
          {!!reasoningOptions.length && (
            <>
              <span className="yomni-model-selector-divider" />
              <Brain
                className="yomni-model-selector-reasoning-icon"
                size={14}
              />
              <span className="yomni-model-selector-reasoning-label">
                {currentReasoning?.label ?? (zh ? "默认" : "Default")}
              </span>
            </>
          )}
          <ChevronDown className="yomni-model-selector-chevron" size={13} />
        </button>
      </Tooltip>
      {open && (
        <MenuSurface
          className="yomni-model-selector-popover model-popover"
          role="dialog"
          aria-label={text.dialog}
        >
          {view === "root" ? (
            <>
              <button
                type="button"
                className="yomni-model-selector-row model-menu-row"
                onClick={() => setView("model")}
              >
                <span>{text.model}</span>
                <span className="yomni-model-selector-value">
                  {current?.label}
                </span>
                <ChevronRight size={14} />
              </button>
              {!!reasoningOptions.length && (
                <button
                  type="button"
                  className="yomni-model-selector-row model-menu-row"
                  onClick={() => setView("reasoning")}
                >
                  <span>{text.reasoning}</span>
                  <span className="yomni-model-selector-value">
                    {currentReasoning?.label}
                  </span>
                  <ChevronRight size={14} />
                </button>
              )}
              {!!harnessOptions.length && (
                <button
                  type="button"
                  className="yomni-model-selector-row model-menu-row"
                  disabled={!onHarnessChange || harnessOptions.length < 2}
                  onClick={() => setView("harness")}
                >
                  <span>{text.harness}</span>
                  <span className="yomni-model-selector-value">
                    {currentHarness?.label}
                  </span>
                  {harnessOptions.length > 1 && <ChevronRight size={14} />}
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                className="yomni-model-selector-back"
                onClick={() => setView("root")}
              >
                <ChevronLeft size={14} />
                {view === "model"
                  ? text.model
                  : view === "harness"
                    ? text.harness
                    : text.reasoning}
              </button>
              {view === "model" && (
                <input
                  autoFocus
                  className="yomni-model-selector-search"
                  aria-label={text.search}
                  placeholder={text.search}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              )}
              <div className="yomni-model-selector-options model-options">
                {view === "model"
                  ? models
                      .filter((item) =>
                        `${item.label} ${item.id} ${item.provider}`
                          .toLowerCase()
                          .includes(query.toLowerCase()),
                      )
                      .map((item) => (
                        <button
                          type="button"
                          key={item.id}
                          disabled={busy || item.disabled}
                          onClick={() => void selectModel(item.id)}
                        >
                          <span className="yomni-model-selector-icon">
                            {item.icon ?? <Brain size={15} />}
                          </span>
                          <span>
                            {item.label} · {item.provider}
                          </span>
                          {item.badges}
                          {value === item.id && <Check size={14} />}
                        </button>
                      ))
                  : view === "harness"
                    ? harnessOptions.map((item) => (
                        <button
                          type="button"
                          key={item.value}
                          onClick={() => {
                            onHarnessChange?.(item.value);
                            close();
                          }}
                        >
                          <span>{item.label}</span>
                          {(harnessValue ?? "") === item.value && (
                            <Check size={14} />
                          )}
                        </button>
                      ))
                    : reasoningOptions.map((item) => (
                        <button
                          type="button"
                          key={item.value}
                          onClick={() => {
                            onReasoningChange?.(item.value);
                            close();
                          }}
                        >
                          <Brain size={14} />
                          <span>{item.label}</span>
                          {reasoningValue === item.value && <Check size={14} />}
                        </button>
                      ))}
              </div>
            </>
          )}
          {status}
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
