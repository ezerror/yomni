"use client";
import { forwardRef, useEffect, useRef, useState } from "react";
import { useReferenceTheme } from "./reference-theme.js";
import { useUi } from "./provider.js";
import {
  AskUserQuestions as Original,
  type AskUserQuestionsProps as OriginalProps,
  type AskUserAnswer as OriginalAnswer,
  type AskUserQuestion as OriginalQuestion,
} from "./reference/ask/registry/default/ask-user-questions.js";
import type { Attachment } from "@yomni/contracts";
import { DecisionQuestions } from "./decision-questions.js";
import { QuestionAttachments } from "./question-attachments.js";
export type { AskUserOption } from "./reference/ask/registry/default/ask-user-questions.js";

export interface AskUserQuestion extends OriginalQuestion { attachmentDraftId?: string; browserAction?: boolean }
export interface AskUserAnswer extends OriginalAnswer { attachments?: readonly Attachment[] }
type Answers = Record<string, AskUserAnswer>;
export interface AskUserQuestionsProps extends Omit<OriginalProps, "hasSupplement" | "answerSupplement" | "questions" | "answers" | "defaultAnswers" | "onComplete" | "onAnswersChange"> {
  decision?: boolean;
  questions: AskUserQuestion[];
  answers?: Answers;
  defaultAnswers?: Answers;
  onComplete?(answers: Answers): void;
  onAnswersChange?(answers: Answers): void;
  draftAnswer?(draftId: string, answer?: AskUserAnswer): Promise<AskUserAnswer | null>;
  pickAttachments?(draftId: string): Promise<readonly Attachment[]>;
}

/** Original reference component; the outer scope isolates its original theme. */
export const AskUserQuestions = forwardRef<
  HTMLDivElement,
  AskUserQuestionsProps
>(function AskUserQuestions(props, ref) {
  const { draftAnswer, pickAttachments, onComplete, onSkip, answers: controlled, defaultAnswers, onAnswersChange, ...form } = props;
  const [draft, setDraft] = useState<Answers>(defaultAnswers ?? {});
  const [page, setPage] = useState(props.defaultCurrentIndex ?? 0);
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string>();
  const index = props.currentIndex ?? page;
  const question = props.questions[index];
  const key = question?.id ?? `q-${index}`;
  const answers = controlled ?? draft;
  const files = answers[key]?.attachments;
  const operations = useRef(new Map<string, Promise<unknown>>());
  const draftClient = useRef(draftAnswer);
  draftClient.current = draftAnswer;
  const draftIds = JSON.stringify(props.questions.flatMap((q, i) => q.attachmentDraftId ? [[q.id ?? `q-${i}`,q.attachmentDraftId]] : []));
  useEffect(() => {
    let mounted = true;
    const client = draftClient.current;
    if (!client || controlled) return;
    for (const [id, token] of JSON.parse(draftIds) as [string,string][]) {
      void client(token).then(saved => {
        if (mounted && saved) setDraft(prev => prev[id] ? prev : {...prev,[id]:saved});
      }).catch(() => {});
    }
    return () => { mounted = false; };
  }, [draftIds, Boolean(controlled), Boolean(draftAnswer)]);
  const setAnswers = (next: Answers) => {
    const current = next[key];
    if (draftAnswer && question?.attachmentDraftId && current) {
      const token = question.attachmentDraftId;
      const previous = operations.current.get(token) ?? Promise.resolve();
      const operation = previous.catch(() => {}).then(() => draftAnswer(token, current));
      operations.current.set(token,operation);
      void operation.catch(() => {});
    }
    if (!controlled) setDraft(next);
    onAnswersChange?.(next);
  };
  const setFiles = (attachments: readonly Attachment[]) => {
    setAnswers({ ...answers, [key]: { ...answers[key], selectedIds: answers[key]?.selectedIds ?? [], questionId: key, skipped: false, attachments } });
  };
  const mergeFiles = (values: Record<string, OriginalAnswer>): Answers => Object.fromEntries(
    Object.entries(values).map(([id, answer]) => {
      // Skip discards the full answer, including attachments retained across navigation.
      const attachments = answer.skipped ? undefined : answers[id]?.attachments;
      return [id, { ...answer, ...(attachments?.length ? {attachments} : {}) }];
    }),
  );
  const compactPicker = !!props.decision && !files?.length && pickError !== key;
  const supplement = files?.length || (pickAttachments && question?.attachmentDraftId) ? (
    <QuestionAttachments compact={compactPicker} files={files ?? []} error={pickError === key}
      onPick={!pickAttachments || !question?.attachmentDraftId ? undefined : async () => {
        setPicking(true);
        setPickError(undefined);
        try {
          const added = await pickAttachments(question.attachmentDraftId!);
          if (added.length) setFiles([...(files ?? []), ...added]);
        } catch {
          setPickError(key);
        } finally {
          setPicking(false);
        }
      }}
      onRemove={!pickAttachments ? undefined : id => setFiles((files ?? []).filter(file => file.id !== id))}
    />
  ) : undefined;
  const theme = useReferenceTheme();
  const { locale } = useUi();
  const labels = locale.startsWith("zh")
    ? {
        progress: (current: number, total: number) =>
          `第 ${current} / ${total} 题`,
        back: "上一题",
        finish: "完成",
        continue: "继续",
        other: "用自己的话回答",
        otherPlaceholder: "用自己的话回答…",
        freeTextPlaceholder: "输入你的回答…",
      }
    : undefined;
  if(props.decision) return <DecisionQuestions key={key} questions={props.questions} index={index} answers={answers} inert={!!props.inert||picking} onChange={setAnswers} onIndex={next=>{setPage(next);props.onCurrentIndexChange?.(next)}} complete={values=>onComplete?.(mergeFiles(values))} supplement={compactPicker ? null : supplement} attachmentAction={compactPicker ? supplement : null} {...(onSkip?{onSkip}:{})}/>;
  return (
    <div className={`yomni-reference-ask ${theme}`}>
      <Original
        labels={labels}
        skipLabel={locale.startsWith("zh") ? "跳过" : "Skip"}
        {...form}
        className={[props.className, controlled && question?.freeText && files?.length && !answers[key]?.otherText ? "yomni-question-files-only" : undefined].filter(Boolean).join(" ")}
        currentIndex={index}
        onCurrentIndexChange={(next) => { setPage(next); props.onCurrentIndexChange?.(next); }}
        inert={props.inert || picking}
        answers={answers}
        onAnswersChange={(values) => setAnswers(mergeFiles(values))}
        onComplete={(values) => onComplete?.(mergeFiles(values))}
        onSkip={onSkip}
        hasSupplement={Boolean(files?.length)}
        answerSupplement={supplement}
        ref={ref}
      />
    </div>
  );
});
