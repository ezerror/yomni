"use client";
import { useId, useRef, useState } from "react";
import { Button, Textarea } from "./primitives.js";
import { useActivityInteraction } from "./execution-style.js";

export interface AgentQuestionProps {
  question: string;
  options?: readonly string[];
  multiple?: boolean;
  answer?: { selectedOptions?: readonly string[]; customAnswer?: string; cancelled?: boolean; error?: string };
  busy?: boolean;
  error?: string;
  locale?: "zh" | "en";
  onSubmit?: (value: { selected: number[]; text: string }) => Promise<boolean>;
  onCancel?: () => Promise<boolean>;
}

/** Completion is controlled by the host; failed submissions retain the draft. */
export function AgentQuestion({ question, options = [], multiple = false, answer, busy = false, error, locale = "zh", onSubmit, onCancel }: AgentQuestionProps) {
  useActivityInteraction(!answer && !!onSubmit);
  const name = useId();
  const [selection, setSelection] = useState<number[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState("");
  const locked = useRef(false);
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const selected = answer ? options.flatMap((option, i) => answer.selectedOptions?.includes(option) ? [i] : []) : selection;
  const value = answer?.customAnswer ?? draft;
  const disabled = busy || pending || !!answer;
  async function act(callback?: () => Promise<boolean>) {
    if (!callback || disabled || locked.current) return;
    locked.current = true;
    setPending(true); setActionError("");
    try { await callback(); }
    catch (cause) { setActionError(cause instanceof Error ? cause.message : String(cause)); }
    finally { locked.current = false; setPending(false); }
  }
  return <section className="yomni-agent-tool-view" aria-label={question}>
    <strong>{question}</strong>
    {answer?.cancelled || answer?.error ? <p role="status">{answer.error ?? t("已取消，本次没有提供答案。", "Cancelled; no answer provided.")}</p> : <form className="yomni-agent-choice" onSubmit={(event) => { event.preventDefault(); if (selection.length || draft.trim()) void act(() => onSubmit?.({ selected: selection, text: draft.trim() }) ?? Promise.resolve(false)); }}>
      <fieldset disabled={disabled} aria-label={question}>
        <div className="yomni-agent-choice-options">{options.map((option, i) => <label key={option} data-selected={selected.includes(i)}><input name={name} type={multiple ? "checkbox" : "radio"} checked={selected.includes(i)} onChange={() => setSelection((current) => multiple ? current.includes(i) ? current.filter((index) => index !== i) : [...current, i] : [i])} /><span>{option}</span></label>)}</div>
        {(!answer || value) && <Textarea label={t("补充回答", "Additional answer")} hideLabel placeholder={t("填写回答或补充说明…", "Your answer or additional details…")} rows={3} maxLength={1000} value={value} onChange={(event) => setDraft(event.target.value)} />}
        {!answer && <Button type="submit" disabled={disabled || (!selection.length && !draft.trim())}>{t("提交回答", "Submit answer")}</Button>}
      </fieldset>
    </form>}
    {!answer && <Button variant="quiet" disabled={disabled} onClick={() => void act(onCancel)}>{t("取消回答", "Cancel question")}</Button>}
    {answer && !answer.cancelled && !answer.error && <small role="status">{t("已提交回答", "Answer submitted")}</small>}
    {(error || actionError) && <p role="alert">{error || actionError}</p>}
  </section>;
}
