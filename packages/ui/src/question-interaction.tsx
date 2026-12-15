"use client";
import { useState, type CSSProperties } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  MessageCircleQuestion,
  PanelsTopLeft,
  MousePointer2,
  Pencil,
} from "./icons.js";
import { QuestionAttachments } from "./question-attachments.js";
import { DecisionSurface } from "./decision-surface.js";
import { Button, IconButton } from "./primitives.js";
import {
  AskUserQuestions,
  type AskUserQuestion,
  type AskUserQuestionsProps,
  type AskUserAnswer,
} from "./ask-user-questions.js";

export interface QuestionInteractionProps {
  questions: AskUserQuestion[];
  className?: string;
  style?: CSSProperties;
  variant?: "card" | "embedded" | "transcript";
  answers?: Record<string, AskUserAnswer>;
  status: "waiting" | "answered" | "cancelled" | "failed" | "interrupted";
  locale?: "zh" | "en";
  busy?: boolean;
  error?: string;
  input?: unknown;
  output?: unknown;
  draftAnswer?: AskUserQuestionsProps["draftAnswer"];
  pickAttachments?: AskUserQuestionsProps["pickAttachments"];
  onComplete?: (answers: Record<string, AskUserAnswer>) => Promise<boolean>;
}

/** Presentation for a question card or a question embedded in a detail pane. */
export function QuestionInteraction({
  questions,
  className,
  style,
  variant = "card",
  answers,
  status,
  locale = "zh",
  busy,
  error,
  onComplete,
  pickAttachments,
  draftAnswer,
}: QuestionInteractionProps) {
  const [reviewOpen, setReviewOpen] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const t = (zh: string, en: string) => (locale === "zh" ? zh : en);
  const embedded = variant === "embedded";
  const formClassName = embedded ? "yomni-question-form-embedded" : undefined;
  const otherLeadingIcon = embedded ? (
    <Pencil
      className="yomni-question-write-icon"
      size={13}
      aria-hidden="true"
    />
  ) : undefined;
  const answered = questions.filter((q, i) => {
    const answer = answers?.[q.id ?? `q-${i}`];
    return answer && !answer.skipped;
  }).length;
  const skipped = questions.filter(
    (q, i) => answers?.[q.id ?? `q-${i}`]?.skipped,
  ).length;
  const label =
    status === "answered"
      ? answered
        ? t(`已回答 ${answered} 个问题`, `Answered ${answered} questions`)
        : t(`已跳过 ${skipped} 个问题`, `Skipped ${skipped} questions`)
      : status === "cancelled"
        ? t("问答已取消", "Questions cancelled")
        : status === "failed"
          ? t("问答失败", "Questions failed")
          : t("问答已中断", "Questions interrupted");
  const submit = async (values: Record<string, AskUserAnswer>) => {
    if (busy || submitting || submitted || !onComplete) return;
    setSubmitting(true);
    setSubmitError("");
    try {
      if (await onComplete(values)) setSubmitted(true);
      else
        setSubmitError(
          t(
            "提交失败，请重试。回答已保留。",
            "Submission failed. Your answers are saved; please retry.",
          ),
        );
    } catch {
      setSubmitError(
        t(
          "提交失败，请重试。回答已保留。",
          "Submission failed. Your answers are saved; please retry.",
        ),
      );
    } finally {
      setSubmitting(false);
    }
  };
  const manual = questions.length === 1 ? questions[0] : undefined;
  const option = manual?.options?.[0];
  if (!embedded && status === "waiting" && manual?.browserAction && manual.options?.length === 1 && option) {
    const id = manual.id ?? "q-0";
    const disabled = busy || submitting || submitted || !onComplete;
    const complete = (skipped: boolean) => void submit({
      [id]: { questionId: id, skipped, selectedIds: skipped ? [] : [option.id ?? "o-0"] },
    });
    return (
      <section className="yomni-manual-browser" role="group" aria-label={t("需要你操作","Your action is needed")} aria-busy={submitting}>
        <header>
          <MousePointer2 size={17} aria-hidden />
          <div><strong>{t("需要你操作","Your action is needed")}</strong><small>{t("应用内浏览器","In-app browser")}</small></div>
          {manual.skippable && <Button variant="quiet" size="small" disabled={disabled} onClick={() => complete(true)}>{t("跳过","Skip")}</Button>}
        </header>
        <div>
          <PanelsTopLeft size={20} aria-hidden />
          <p dir="auto">{manual.title}</p>
          {option.description && <small>{option.description}</small>}
          {(error || submitError) && <p role="alert">{error || submitError}</p>}
          <Button disabled={disabled} onClick={() => complete(false)}>{option.title}</Button>
        </div>
      </section>
    );
  }
  const interaction = (
    <section
      className={["yomni-question-interaction", className]
        .filter(Boolean)
        .join(" ")}
      style={style}
      data-status={status}
      data-variant={variant}
      aria-label={t("用户问答", "User questions")}
    >
      {status === "waiting" ? (
        <>
          {!embedded && (
            <p className="yomni-question-prompt">
              <MessageCircleQuestion size={15} aria-hidden="true" />
              {t("需要你回答", "Your input is needed")}
            </p>
          )}
          <AskUserQuestions
            decision={!embedded}
            questions={questions}
            className={formClassName}
            headingLevel={embedded ? 2 : 3}
            otherLeadingIcon={otherLeadingIcon}
            currentIndex={currentIndex}
            onCurrentIndexChange={setCurrentIndex}
            draftAnswer={draftAnswer}
            pickAttachments={pickAttachments}
            inert={busy || submitting || submitted || !onComplete}
            onComplete={submit}
          />
        </>
      ) : status === "answered" && variant === "transcript" ? (
        <dl className="yomni-question-answers">
          {questions.map((question, index) => {
            const id = question.id ?? "q-" + index;
            const answer = answers?.[id];
            const selected = (question.options ?? []).filter((option, i) =>
              answer?.selectedIds?.includes(option.id ?? "o-" + i),
            );
            const notes = answer?.otherText?.trim();
            const files = answer?.attachments;
            return (
              <div key={id}>
                <dt>
                  {questions.length > 1 && <span aria-hidden="true">{index + 1}</span>}
                  {question.title}
                </dt>
                <dd>
                  {answer?.skipped ? (
                    <span className="yomni-question-muted">{t("已跳过", "Skipped")}</span>
                  ) : (
                    <>
                      {selected.map((option, i) => (
                        <div key={option.id ?? i} className="yomni-question-choice">
                          <Check size={13} aria-hidden="true" />
                          <span>{option.title}</span>
                        </div>
                      ))}
                      {notes && <div className="yomni-question-note">{notes}</div>}
                      {!!files?.length && <QuestionAttachments files={files} />}
                      {!selected.length && !notes && !files?.length && (
                        <span className="yomni-question-muted">{t("未记录回答", "No answer recorded")}</span>
                      )}
                    </>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : status === "answered" ? (
        <>
          {embedded ? (
            <p className="yomni-question-prompt" role="status">
              <Check size={15} />
              {label}
            </p>
          ) : (
            <button
              type="button"
              className="yomni-decision-receipt"
              aria-expanded={reviewOpen}
              onClick={() => setReviewOpen(!reviewOpen)}
            >
              <Check size={14} aria-hidden="true" />
              {label}
            </button>
          )}
          <div
            hidden={!embedded && !reviewOpen}
            className="yomni-question-readonly"
            tabIndex={0}
            aria-label={t(
              "只读问答，使用左右方向键切换问题",
              "Read-only questions, use left and right arrows to navigate",
            )}
            onPointerDown={(event) => {
              if (!(event.target as HTMLElement).closest("button"))
                event.currentTarget.focus({ preventScroll: true });
            }}
            onKeyDown={(event) => {
              if (
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey
              )
                return;
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
                return;
              event.preventDefault();
              event.stopPropagation();
              setCurrentIndex((index) =>
                Math.max(
                  0,
                  Math.min(
                    questions.length - 1,
                    index + (event.key === "ArrowRight" ? 1 : -1),
                  ),
                ),
              );
            }}
          >
            <AskUserQuestions
              questions={questions}
              className={formClassName}
              headingLevel={embedded ? 2 : 3}
              otherLeadingIcon={otherLeadingIcon}
              answers={answers}
              currentIndex={currentIndex}
              inert
            />
            {questions.length > 1 && (
              <nav
                className="yomni-question-review"
                aria-label={t("查看回答", "Review answers")}
              >
                <IconButton
                  variant="quiet"
                  size="small"
                  aria-label={t("上一题", "Previous question")}
                  type="button"
                  disabled={currentIndex === 0}
                  onClick={() => setCurrentIndex(currentIndex - 1)}
                >
                  <ChevronLeft size={16} aria-hidden="true" />
                </IconButton>
                <IconButton
                  variant="quiet"
                  size="small"
                  aria-label={t("下一题", "Next question")}
                  type="button"
                  disabled={currentIndex >= questions.length - 1}
                  onClick={() => setCurrentIndex(currentIndex + 1)}
                >
                  <ChevronRight size={16} aria-hidden="true" />
                </IconButton>
              </nav>
            )}
          </div>
        </>
      ) : (
        <p className="yomni-question-muted" role="status">
          {label}
        </p>
      )}
      {(error || submitError) && (
        <p className="yomni-question-error" role="alert">
          {error || submitError}
        </p>
      )}
    </section>
  );
  if (status !== "waiting" || embedded) return interaction;
  return (
    <DecisionSurface
      kind="question"
      title={t("需要你选择", "Your input is needed")}
      summary={questions[currentIndex]?.title ?? ""}
      pages={
        questions.length > 1 ? (
          <nav className="yomni-decision-pages">
            {questions.map((q, i) => (
              <button
                key={q.id ?? i}
                type="button"
                disabled={busy || submitting}
                aria-label={t(`第 ${i + 1} 题`, `Question ${i + 1}`)}
                aria-current={i === currentIndex}
                onClick={() => setCurrentIndex(i)}
              >
                {i + 1}
              </button>
            ))}
          </nav>
        ) : null
      }
    >
      {interaction}
    </DecisionSurface>
  );
}
