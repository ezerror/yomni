"use client";
import { useId, useRef, useState } from "react";
import { CircleHelp, Plus, Trash2 } from "lucide-react";
import { Button, Input } from "./primitives.js";
import { Card } from "./card.js";
import { useUi } from "./provider.js";

export interface HeaderPreset { name: string; value: string; }
export const defaultHeaderPresets: readonly HeaderPreset[] = [
  { name: "User-Agent", value: "Modera" }, { name: "X-Client-Name", value: "Modera" }, { name: "X-Title", value: "Modera" }, { name: "X-Request-ID", value: "Modera-{{session_id}}" },
];
export interface VariableOption { token: string; description: string; }
export interface VariableInputProps { label: string; value: string; onChange: (value: string) => void; variables?: readonly VariableOption[]; }
export function VariableInput({ label, value, onChange, variables }: VariableInputProps) {
  const { locale } = useUi();
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const options = variables ?? [
    { token: "{{session_id}}", description: locale === "en" ? "Current session ID" : "当前对话 ID" },
    { token: "{{conversation_id}}", description: locale === "en" ? "Current conversation ID" : "当前会话 ID" },
  ];
  const title = locale === "en" ? "Available variables" : "可用变量";
  return <div className="mu-variable-input"><Input ref={input} label={label} hideLabel value={value} onChange={onChange} placeholder={locale === "en" ? "Value" : "值"} rightIcon={<button type="button" className="mu-variable-trigger" aria-label={title} aria-controls={id} onClick={(event) => { const el = popup.current; if (!el) return; if (el.matches(":popover-open")) { el.hidePopover(); return; } el.showPopover(); const rect = event.currentTarget.getBoundingClientRect(); el.style.left = `${Math.max(12, Math.min(rect.right - el.offsetWidth, innerWidth - el.offsetWidth - 12))}px`; el.style.top = `${Math.max(12, Math.min(rect.bottom + 6, innerHeight - el.offsetHeight - 12))}px`; }}><CircleHelp size={17} /></button>} />
    <Card id={id} ref={popup} popover="auto" className="mu-variable-popover"><strong>{title}</strong><p>{locale === "en" ? "Insert at the cursor. Variables are replaced when the request is sent." : "点击插入到值中，发送时替换为当前对话 ID；获取列表和测试时省略包含该变量的请求头。"}</p>{options.map((option) => <button type="button" key={option.token} onClick={() => { const start = input.current?.selectionStart ?? value.length; const end = input.current?.selectionEnd ?? start; onChange(value.slice(0, start) + option.token + value.slice(end)); popup.current?.hidePopover(); input.current?.focus(); }}><code>{option.token}</code><span>{option.description}</span></button>)}</Card>
  </div>;
}

export function RequestHeadersEditor({ value, onChange, presets = defaultHeaderPresets }: { value: Readonly<Record<string, string>>; onChange: (value: Record<string, string>) => void; presets?: readonly HeaderPreset[] }) {
  const { locale } = useUi();
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const duplicate = Object.keys(value).some((key) => key.toLowerCase() === name.trim().toLowerCase());
  const add = () => { if (!name.trim() || duplicate) return; onChange({ ...value, [name.trim()]: content }); setName(""); setContent(""); };
  const changeName = (next: string) => { setName(next); const preset = presets.find((item) => item.name.toLowerCase() === next.toLowerCase()); if (preset) setContent(preset.value); };
  return <div className="mu-request-headers"><div className="mu-request-header-labels"><span>{locale === "en" ? "Header name" : "请求头名称"}</span><span>{locale === "en" ? "Value" : "值"}</span></div>
    {Object.entries(value).map(([key, val]) => <div className="mu-request-header-row" key={key}><Input label={`${key} ${locale === "en" ? "Header name" : "请求头名称"}`} hideLabel value={key} onChange={(next) => { if (!next.trim() || Object.keys(value).some((item) => item !== key && item.toLowerCase() === next.toLowerCase())) return; onChange(Object.fromEntries(Object.entries(value).map(([item, itemValue]) => [item === key ? next : item, itemValue]))); }} /><VariableInput label={`${key} ${locale === "en" ? "Value" : "值"}`} value={val} onChange={(next) => onChange({ ...value, [key]: next })} /><Button variant="quiet" size="icon" aria-label={locale === "en" ? `Remove ${key}` : `删除 ${key}`} onClick={() => { const next = { ...value }; delete next[key]; onChange(next); }}><Trash2 size={15} /></Button></div>)}
    <div className="mu-request-header-row"><Input label={locale === "en" ? "Header name" : "请求头名称"} hideLabel value={name} onChange={changeName} placeholder={locale === "en" ? "Header name" : "请求头名称"} suggestions={presets.map((item) => ({ value: item.name, label: item.value }))} /><VariableInput label={locale === "en" ? "Value" : "值"} value={content} onChange={setContent} /><Button variant="quiet" size="icon" aria-label={locale === "en" ? "Add header" : "添加请求头"} disabled={!name.trim() || duplicate} onClick={add}><Plus size={15} /></Button></div>
  </div>;
}
