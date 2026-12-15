import { useRef, useState, type ReactNode } from "react";
import { Check, Pencil, ChevronLeft, CornerDownLeft } from "./icons.js";
import { Button, IconButton } from "./primitives.js";
import { useLabel } from "./provider.js";
import type { AskUserQuestion, AskUserAnswer } from "./ask-user-questions.js";

type Values = Record<string, AskUserAnswer>;
export function DecisionQuestions({
  questions,
  index,
  answers,
  inert,
  onChange,
  onIndex,
  complete,
  supplement,
  attachmentAction,
  onSkip,
}: {
  questions: AskUserQuestion[];
  index: number;
  answers: Values;
  inert: boolean;
  onChange(values: Values): void;
  onIndex(index: number): void;
  complete(values: Values): void;
  supplement: ReactNode;
  attachmentAction: ReactNode;
  onSkip?(id: string, index: number): void;
}) {
  const t = useLabel(),
    q = questions[index];
  const [error, showError] = useState("");
  const form = useRef<HTMLDivElement>(null);
  if (!q) return null;
  const id = q.id ?? "q-" + index,
    answer = answers[id],
    selected = answer?.selectedIds ?? [],
    notes = answer?.otherText ?? "";
  const items = q.freeText ? [] : (q.options ?? []);
  const valid = !!(
    selected.length ||
    notes.trim() ||
    answer?.attachments?.length
  );
  const last = index === questions.length - 1;
  function set(ids: string[], value = notes) {
    showError("");
    onChange({
      ...answers,
      [id]: {
        ...answer,
        questionId: id,
        selectedIds: ids,
        otherText: value,
        skipped: false,
      },
    });
  }
  function choose(i: number) {
    const opt = items[i];
    if (!opt || inert) return;
    const key = opt.id ?? "o-" + i;
    set(
      q!.multiSelect
        ? selected.includes(key)
          ? selected.filter((k) => k !== key)
          : [...selected, key]
        : [key],
    );
  }
  function forward(skip = false) {
    if (inert || (!skip && !valid)) return;
    const message =
      !skip && q?.freeText ? q.freeTextValidate?.(notes) : undefined;
    if (message) {
      showError(message);
      return;
    }
    const values = skip
      ? { ...answers, [id]: { questionId: id, selectedIds: [], skipped: true } }
      : answers;
    if (skip) {
      onChange(values);
      onSkip?.(id, index);
    }
    if (!last) {
      onIndex(index + 1);
      return;
    }
    const missing = questions.findIndex((question, i) => {
      const a = values[question.id ?? "q-" + i];
      return (
        !a ||
        (!a.skipped &&
          question.freeText &&
          !!question.freeTextValidate?.(a.otherText ?? "")) ||
        (!a.skipped &&
          !a.selectedIds.length &&
          !a.otherText?.trim() &&
          !a.attachments?.length)
      );
    });
    if (missing >= 0) {
      onIndex(missing);
      return;
    }
    complete(values);
  }
  return (
    <div
      ref={form}
      className="yomni-decision-questions"
      inert={inert}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.defaultPrevented) return;
        if (event.target instanceof HTMLTextAreaElement) {
          if (
            event.key === "Enter" &&
            (event.ctrlKey ||
              event.metaKey ||
              (!event.shiftKey &&
                (!q.freeText || q.freeTextMultiline === false)))
          ) {
            event.preventDefault();
            forward();
          }
          return;
        }
        if (event.altKey || event.metaKey || event.ctrlKey) return;
        const buttons = Array.from(
          form.current?.querySelectorAll<HTMLButtonElement>("[data-choice]") ??
            [],
        );
        if (!buttons.length) return;
        const current = buttons.indexOf(event.target as HTMLButtonElement);
        if (event.key === "Enter" && current >= 0) {
          event.preventDefault();
          if (
            valid &&
            (q.multiSelect ||
              buttons[current]?.getAttribute("aria-checked") === "true")
          )
            forward();
          else choose(current);
          return;
        }
        const i = /^[1-9]$/.test(event.key)
          ? Number(event.key) - 1
          : event.key === "ArrowDown"
            ? (current + 1) % buttons.length
            : event.key === "ArrowUp"
              ? (current + buttons.length - 1) % buttons.length
              : -1;
        if (!buttons[i]) return;
        event.preventDefault();
        buttons[i]?.focus();
        if (!q.multiSelect || /^\d$/.test(event.key)) choose(i);
      }}
    >
      <div className="yomni-decision-scroll" key={id}>
        <h3>{q.title}</h3>
        {!!items.length && (
          <div
            className="yomni-decision-options"
            role={q.multiSelect ? "group" : "radiogroup"}
            aria-label={q.title}
          >
            {items.map((o, i) => {
              const chosen = selected.includes(o.id ?? "o-" + i);
              return (
                <button
                  key={o.id ?? i}
                  data-choice={i}
                  type="button"
                  role={q.multiSelect ? "checkbox" : "radio"}
                  aria-checked={chosen}
                  onClick={() => choose(i)}
                >
                  <kbd>{i + 1}</kbd>
                  <span>
                    {o.title}
                    {o.description && <small>{o.description}</small>}
                  </span>
                  {chosen && <Check size={15} />}
                </button>
              );
            })}
          </div>
        )}
        {q.freeText && (
          <textarea
            className="yomni-decision-answer"
            aria-label={q.title}
            rows={q.freeTextMultiline === false ? 1 : 3}
            placeholder={
              q.freeTextPlaceholder ?? t("输入你的回答…", "Type your answer…")
            }
            value={notes}
            onChange={(e) => set([], e.target.value)}
          />
        )}
        {supplement}
        {error && <div role="alert">{error}</div>}
      </div>
      <footer>
        {!q.freeText && q.allowOther !== false ? (
          <label className="yomni-decision-note">
            <Pencil size={14} />
            <textarea
              rows={1}
              placeholder={q.otherPlaceholder ?? t("补充说明…", "Add a note…")}
              aria-label={t("补充回答", "Additional answer")}
              value={notes}
              onChange={(e) => set(selected, e.target.value)}
            />
          </label>
        ) : (
          <span style={{ flex: 1 }} />
        )}
        {attachmentAction}
        {index > 0 && (
          <IconButton
            aria-label={t("上一题", "Previous question")}
            variant="quiet"
            onClick={() => onIndex(index - 1)}
          >
            <ChevronLeft size={14} />
          </IconButton>
        )}
        {q.skippable !== false && (
          <Button variant="quiet" onClick={() => forward(true)}>
            {t("跳过", "Skip")}
          </Button>
        )}
        <Button disabled={!valid} variant="primary" onClick={() => forward()}>
          {q.nextLabel ??
            (last ? t("提交回答", "Submit answers") : t("下一题", "Next"))}
          <CornerDownLeft size={13} />
        </Button>
      </footer>
    </div>
  );
}
