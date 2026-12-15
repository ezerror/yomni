import type { Attachment } from "@yomni/contracts";

export interface Question {
  questions: BatchQuestion[];
}
export interface BatchQuestion {
  browserAction?: boolean;
  id: string;
  attachmentDraftId?: string;
  title: string;
  options: { id: string; title: string; description?: string }[];
  multiSelect: boolean;
  allowOther: boolean;
  skippable: boolean;
  freeText: boolean;
  layout?: "inline" | "stacked";
  chipPosition?: "left" | "right";
  otherPlaceholder?: string;
  freeTextPlaceholder?: string;
  freeTextMultiline?: boolean;
  nextLabel?: string;
}
export interface Answer {
  question: string;
  answered: boolean;
  cancelled: boolean;
  selectedOptions: string[];
  customAnswer: string;
  answers: string[];
  responses: {
    questionId: string;
    question: string;
    selectedIds: string[];
    selectedOptions: string[];
    otherText: string;
    attachments?: Attachment[];
    skipped: boolean;
  }[];
}
export function normalizeQuestion(raw: unknown): Question {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).some((key) => key !== "questions")
  )
    throw new Error(
      "Use the questions array; legacy question/options/multiple is not supported",
    );
  const list = (raw as { questions?: unknown }).questions;
  if (!Array.isArray(list) || !list.length || list.length > 12)
    throw new Error("Provide 1 to 12 questions");
  const questions = list.map((value, index): BatchQuestion => {
    if (!value || typeof value !== "object")
      throw new Error("Invalid question");
    const q = value as Record<string, unknown>;
    const string = (value: unknown, max: number) => {
      if (typeof value !== "string" || !value.trim() || value.length > max)
        throw new Error("Invalid question text or ID");
      return value.trim();
    };
    for (const name of [
      "browserAction",
      "multiSelect",
      "allowOther",
      "skippable",
      "freeText",
      "freeTextMultiline",
    ])
      if (q[name] !== undefined && typeof q[name] !== "boolean")
        throw new Error(`Invalid ${name}`);
    if (
      q.layout !== undefined &&
      !["inline", "stacked"].includes(String(q.layout))
    )
      throw new Error("Invalid layout");
    if (
      q.chipPosition !== undefined &&
      !["left", "right"].includes(String(q.chipPosition))
    )
      throw new Error("Invalid chipPosition");
    const rawOptions = q.options ?? [];
    if (!Array.isArray(rawOptions) || rawOptions.length > 16)
      throw new Error("Invalid options");
    const options = rawOptions.map((option, i) => {
      const o =
        typeof option === "string"
          ? { title: option }
          : (option as Record<string, unknown>);
      if (!o || typeof o !== "object") throw new Error("Invalid options");
      return {
        id: o.id === undefined ? `o-${i}` : string(o.id, 100),
        title: string(o.title, 200),
        ...(o.description === undefined
          ? {}
          : { description: string(o.description, 1000) }),
      };
    });
    if (new Set(options.map((o) => o.id)).size !== options.length)
      throw new Error("Duplicate option IDs");
    const freeText = q.freeText === true || !options.length;
    if (q.browserAction && (list.length !== 1 || options.length !== 1 || freeText || q.multiSelect || q.allowOther))
      throw new Error("A browser action requires one question with one completion option and no text input.");
    return {
      id: q.id === undefined ? `q-${index}` : string(q.id, 100),
      title: string(q.title, 2000),
      options: freeText ? [] : options,
      multiSelect: q.multiSelect === true,
      ...(q.browserAction ? { browserAction: true } : {}),
      allowOther: !q.browserAction && q.allowOther !== false,
      skippable: q.skippable !== false,
      freeText,
      ...(q.layout === undefined
        ? {}
        : { layout: q.layout as BatchQuestion["layout"] }),
      ...(q.chipPosition === undefined
        ? {}
        : { chipPosition: q.chipPosition as BatchQuestion["chipPosition"] }),
      ...(q.freeTextMultiline === undefined
        ? {}
        : { freeTextMultiline: q.freeTextMultiline as boolean }),
      ...Object.fromEntries(
        ["otherPlaceholder", "freeTextPlaceholder", "nextLabel"]
          .filter((key) => q[key] !== undefined)
          .map((key) => [key, string(q[key], 200)]),
      ),
    };
  });
  if (new Set(questions.map((q) => q.id)).size !== questions.length)
    throw new Error("Duplicate question IDs");
  if (JSON.stringify(questions).length > 90000)
    throw new Error("Questions exceed the total text budget");
  return { questions };
}
