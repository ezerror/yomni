import React from "react";
import {
  QuestionInteraction,
  ToolExecution,
  parseToolOutput,
  type AskUserQuestion,
  type AskUserAnswer,
  type QuestionInteractionProps,
} from "@yomni/ui";
import type { PluginToolRendererProps } from "@yomni/plugin-sdk/agent";
import type { Question, Answer } from "../shared/question";

export default function QuestionResult({
  call,
  result,
  state,
  title,
  locale,
  open,
  onOpenChange,
  data,
  busy,
  error,
  act,
  pickAttachments,
  draftAnswer,
}: PluginToolRendererProps & Pick<QuestionInteractionProps, "pickAttachments" | "draftAnswer">) {
  const snapshot = data as { question?: Question; answer?: Answer } | undefined;
  const input = snapshot?.question ?? (call.input as Question);
  const answer =
    snapshot?.answer ??
    (result ? (parseToolOutput(result) as Answer) : undefined);
  const questions: AskUserQuestion[] = (input.questions ?? []).map((q, i) => ({
    ...q,
    id: q.id ?? `q-${i}`,
    freeText: q.freeText || !q.options?.length,
    allowOther: q.allowOther !== false,
    skippable: q.skippable !== false,
    options: q.options?.map((o, j) =>
      typeof o === "string"
        ? { id: `o-${j}`, title: o }
        : { ...o, id: o.id ?? `o-${j}` },
    ),
  }));
  const answers: Record<string, AskUserAnswer> | undefined =
    answer && Array.isArray(answer.responses) && !answer.cancelled
      ? Object.fromEntries(
          (answer.responses ?? []).map((r) => [
            r.questionId,
            {
              questionId: r.questionId,
              selectedIds: r.selectedIds,
              otherText: r.otherText,
              skipped: r.skipped,
              ...(r.attachments?.length ? { attachments: r.attachments } : {}),
            },
          ]),
        )
      : undefined;
  const zh = locale === "zh";
  const count = Object.values(answers ?? {}).filter(item => !item.skipped).length;
  const summary = !answers ? title
    : count === 0 ? (zh ? "已跳过问答" : "Questions skipped")
    : zh ? "已回答 " + count + " 个问题" : "Answered " + count + (count === 1 ? " question" : " questions");
  const interaction = (
    <QuestionInteraction
      key={call.id}
      questions={questions}
      variant={answers ? "transcript" : "card"}
      answers={answers}
      status={
        answer?.cancelled
          ? "cancelled"
          : answers
            ? "answered"
            : state === "running"
              ? "waiting"
              : state === "failed"
                ? "failed"
                : "interrupted"
      }
      input={call.input}
      output={answer}
      locale={locale}
      busy={busy}
      error={error}
      draftAnswer={draftAnswer}
      pickAttachments={pickAttachments}
      onComplete={(values) =>
        act?.("answer", JSON.stringify({ answers: values })) ??
        Promise.resolve(false)
      }
    />
  );
  if (!answer && state === "running" && questions.length === 1 && questions[0]?.browserAction)
    return interaction;
  return (
    <ToolExecution
      kind="question"
      name={call.name}
      title={summary}
      state={state}
      input={call.input}
      output={answer}
      error={error}
      tone="violet"
      locale={locale}
      open={open}
      onOpenChange={onOpenChange}
      awaitingInput={!answer && state === "running"}
    >
      {interaction}
    </ToolExecution>
  );
}
