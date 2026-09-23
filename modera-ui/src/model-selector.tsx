"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Brain, Check, ChevronDown, ChevronLeft, ChevronRight, Settings } from "lucide-react";
import { cx } from "./provider.js";

export interface ChatModelOption { id: string; label: string; provider: string; icon?: ReactNode; disabled?: boolean; }
export interface ModelSelectorProps {
  models: readonly ChatModelOption[];
  value: string;
  onValueChange: (value: string) => void;
  reasoningOptions?: readonly { value: string; label: string }[];
  reasoningValue?: string;
  onReasoningChange?: (value: string) => void;
  onSettings?: () => void;
  disabled?: boolean;
  locale?: "zh" | "en";
  className?: string;
}
export function ModelSelector({ models, value, onValueChange, reasoningOptions = [], reasoningValue, onReasoningChange, onSettings, disabled, locale = "zh", className }: ModelSelectorProps) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"root" | "model" | "reasoning">("root");
  const [query, setQuery] = useState("");
  const current = models.find((item) => item.id === value);
  const currentReasoning = reasoningOptions.find((item) => item.value === reasoningValue);
  const zh = locale !== "en";
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  return <div className={cx("mu-model-selector", className)} ref={root}>
    <button ref={trigger} type="button" className="mu-model-selector-trigger" disabled={disabled} aria-label={zh ? "选择模型和思考等级" : "Choose model and reasoning"} aria-haspopup="dialog" aria-expanded={open} onClick={() => { setView("root"); setQuery(""); setOpen(!open); }}>
      <span className="mu-model-selector-icon">{current?.icon ?? <Brain size={15} />}</span><span className="mu-model-selector-name">{current?.label ?? (zh ? "选择模型" : "Choose model")}</span>
      {!!reasoningOptions.length && <><span className="mu-model-selector-divider" /><Brain size={14} /><span>{currentReasoning?.label ?? (zh ? "默认" : "Default")}</span></>}
      <ChevronDown size={13} />
    </button>
    {open && <div className="mu-model-selector-popover" role="dialog" aria-label={zh ? "模型配置" : "Model configuration"}>
      {view === "root" ? <>
        <button type="button" className="mu-model-selector-row" onClick={() => setView("model")}><span>{zh ? "模型" : "Model"}</span><span className="mu-model-selector-value">{current?.label}</span><ChevronRight size={14} /></button>
        {!!reasoningOptions.length && <button type="button" className="mu-model-selector-row" onClick={() => setView("reasoning")}><span>{zh ? "思考等级" : "Reasoning"}</span><span className="mu-model-selector-value">{currentReasoning?.label}</span><ChevronRight size={14} /></button>}
      </> : <>
        <button type="button" className="mu-model-selector-back" onClick={() => setView("root")}><ChevronLeft size={14} />{view === "model" ? (zh ? "模型" : "Model") : (zh ? "思考等级" : "Reasoning")}</button>
        {view === "model" && <input autoFocus className="mu-model-selector-search" aria-label={zh ? "搜索模型" : "Search models"} placeholder={zh ? "搜索模型" : "Search models"} value={query} onChange={(event) => setQuery(event.target.value)} />}
        <div className="mu-model-selector-options">{view === "model" ? models.filter((item) => `${item.label} ${item.id} ${item.provider}`.toLowerCase().includes(query.toLowerCase())).map((item) => <button type="button" key={item.id} disabled={item.disabled} onClick={() => { onValueChange(item.id); close(); }}><span className="mu-model-selector-icon">{item.icon ?? <Brain size={15} />}</span><span>{item.label} · {item.provider}</span>{value === item.id && <Check size={14} />}</button>) : reasoningOptions.map((item) => <button type="button" key={item.value} onClick={() => { onReasoningChange?.(item.value); close(); }}><Brain size={14} /><span>{item.label}</span>{reasoningValue === item.value && <Check size={14} />}</button>)}</div>
      </>}
      {onSettings && <button type="button" className="mu-model-selector-settings" onClick={() => { close(); onSettings(); }}><Settings size={14} />{zh ? "设置" : "Settings"}</button>}
    </div>}
  </div>;
}
