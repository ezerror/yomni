"use client";
import { forwardRef } from "react";
import { useReferenceTheme } from "./reference-theme.js";
import { useUi } from "./provider.js";
import {
  AskUserQuestions as Original,
  type AskUserQuestionsProps,
} from "./reference/ask/registry/default/ask-user-questions.js";
export type {
  AskUserOption,
  AskUserQuestion,
  AskUserAnswer,
  AskUserQuestionsProps,
} from "./reference/ask/registry/default/ask-user-questions.js";

/** Original reference component; the outer scope isolates its original theme. */
export const AskUserQuestions = forwardRef<
  HTMLDivElement,
  AskUserQuestionsProps
>(function AskUserQuestions(props, ref) {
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
  return (
    <div className={`yomni-reference-ask ${theme}`}>
      <Original
        labels={labels}
        skipLabel={locale.startsWith("zh") ? "跳过" : "Skip"}
        {...props}
        ref={ref}
      />
    </div>
  );
});
