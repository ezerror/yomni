"use client";
import { forwardRef } from "react";
import { useReferenceTheme } from "./reference-theme.js";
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
  return (
    <div className={`mu-reference-ask ${theme}`}>
      <Original {...props} ref={ref} />
    </div>
  );
});
