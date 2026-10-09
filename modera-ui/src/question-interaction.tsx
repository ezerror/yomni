"use client";
import { useState } from "react";
import { Check, ChevronDown, MessageCircleQuestion } from "lucide-react";
import {
  AskUserQuestions,
  type AskUserQuestion,
  type AskUserAnswer,
} from "./ask-user-questions.js";

export interface QuestionInteractionProps {
  questions: AskUserQuestion[];
  answers?: Record<string, AskUserAnswer>;
  status: "waiting" | "answered" | "cancelled" | "failed" | "interrupted";
  locale?: "zh" | "en";
  busy?: boolean;
  error?: string;
  input?: unknown;
  output?: unknown;
  onComplete?: (answers: Record<string, AskUserAnswer>) => Promise<boolean>;
}

/** Chat presentation around the untouched original question component. */
export function QuestionInteraction({
  questions,
  answers,
  status,
  locale = "zh",
  busy,
  error,
  input,
  output,
  onComplete,
}: QuestionInteractionProps) {
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const t = (zh: string, en: string) => (locale === "zh" ? zh : en);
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
  return (
    <section
      className="mu-question-interaction"
      data-status={status}
      aria-label={t("用户问答", "User questions")}
    >
      {status === "waiting" ? (
        <>
          <p className="mu-question-prompt">
            <MessageCircleQuestion size={15} aria-hidden="true" />
            {t("需要你回答", "Your input is needed")}
          </p>
          <AskUserQuestions
            questions={questions}
            inert={busy || submitting || submitted || !onComplete}
            onComplete={async (values) => {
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
            }}
          />
        </>
      ) : status === "answered" ? (
        <details className="mu-question-answers">
          <summary>
            <Check size={15} aria-hidden="true" />
            <span>{label}</span>
            {answered > 0 && skipped > 0 && (
              <small>{t(`跳过 ${skipped} 题`, `${skipped} skipped`)}</small>
            )}
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <ol>
            {questions.map((q, i) => {
              const answer = answers?.[q.id ?? `q-${i}`];
              const selected =
                answer?.selectedIds.map(
                  (id) =>
                    q.options?.find((o, j) => (o.id ?? `o-${j}`) === id)
                      ?.title ?? id,
                ) ?? [];
              return (
                <li key={q.id ?? i}>
                  <h4>{q.title}</h4>
                  {answer?.skipped ? (
                    <p className="mu-question-muted">
                      {t("已跳过", "Skipped")}
                    </p>
                  ) : (
                    <>
                      {selected.length > 0 && (
                        <p>{selected.join(t("、", ", "))}</p>
                      )}
                      {answer?.otherText && <p>{answer.otherText}</p>}
                      {!selected.length && !answer?.otherText && (
                        <p className="mu-question-muted">
                          {t("未回答", "No answer")}
                        </p>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ol>
        </details>
      ) : (
        <p className="mu-question-muted" role="status">
          {label}
        </p>
      )}
      {(error || submitError) && (
        <p className="mu-question-error" role="alert">
          {error || submitError}
        </p>
      )}
      <details className="mu-question-call-details">
        <summary>{t("调用详情", "Call details")}</summary>
        <div>
          <span>{t("参数", "Arguments")}</span>
          <pre>{JSON.stringify(input, null, 2)}</pre>
          {output !== undefined && (
            <>
              <span>{t("结果", "Result")}</span>
              <pre>{JSON.stringify(output, null, 2)}</pre>
            </>
          )}
        </div>
      </details>
    </section>
  );
}
