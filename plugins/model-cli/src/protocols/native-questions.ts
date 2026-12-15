import { z } from "zod";

interface Question {
  id: string;
  question: string;
  header?: string;
  options: { id: string; label: string; description?: string }[];
  multiSelect: boolean;
  freeTextQuestionId?: string;
  skippable?: true;
}
export interface NativeAnswers {
  kind: "answers";
  answers: { questionId: string; optionIds: string[]; other?: string }[];
}
export type AskNative = (key: string, questions: readonly Question[], signal?: AbortSignal) => Promise<NativeAnswers | null>;

const optionQuestion = z.object({
  toolCall: z.object({ title: z.string().optional() }),
  options: z.array(z.object({ optionId:z.string().min(1), name:z.string().trim().min(1) })).min(1).max(16),
});

export function nativeOptionQuestion(params: unknown) {
  const { toolCall, options } = optionQuestion.parse(params);
  if (new Set(options.map(o => o.optionId)).size !== options.length) throw new Error("Ambiguous question");
  const questions = [{ id:"q1", question:toolCall.title || "Question", multiSelect:false,
    options: options.map((o, i) => ({ id:"o" + (i + 1), label:o.name })) }];
  return {
    body: { kind:"question" as const, questions },
    reply(response: NativeAnswers | null) {
      if (!response) return { outcome: { outcome:"cancelled" } };
      const index = checkedAnswers(questions, response)[0]!.indices[0]!;
      return { outcome: { outcome:"selected", optionId:options[index]!.optionId } };
    },
  };
}

const toolResponse = z.object({
  answered: z.literal(true), cancelled: z.literal(false),
  responses: z.array(z.object({
    questionId: z.string(), selectedIds: z.array(z.string()), otherText: z.string(), skipped: z.boolean(),
  })),
});

export function readAnswers(text: string): NativeAnswers | null {
  let data: unknown;
  try { data = JSON.parse(text); } catch { return null; }
  const parsed = toolResponse.safeParse(data);
  if (!parsed.success) return null;
  return {
    kind: "answers",
    answers: parsed.data.responses.map(r => ({
      questionId: r.questionId, optionIds: r.skipped ? [] : r.selectedIds,
      ...(!r.skipped && r.otherText.trim() && { other: r.otherText.trim() }),
    })),
  };
}

export function toolQuestions(questions: readonly Question[]) {
  return { questions: questions.map(q => ({
    id: q.id, title: q.question, multiSelect: q.multiSelect, skippable: !!q.skippable,
    freeText: !q.options.length, allowOther: !!q.freeTextQuestionId,
    options: q.options.map(({ id, label, description }) => ({ id, title: label, ...(description && { description }) })),
  })) };
}

export function checkedAnswers(questions: Question[], response: NativeAnswers) {
  const invalid = () => new Error("Answer does not match the offered questions");
  if (response.kind !== "answers" || response.answers.length !== questions.length) throw invalid();
  return questions.map(q => {
    const answer = response.answers.find(a => a.questionId === q.id);
    if (!answer) throw invalid();
    const other = answer.other?.trim();
    const ids = answer.optionIds;
    if ((!q.skippable && !ids.length && !other) || (other && !q.freeTextQuestionId)
        || (!q.multiSelect && ids.length + Number(!!other) > 1) || new Set(ids).size !== ids.length)
      throw invalid();
    const indices = ids.map(id => q.options.findIndex(o => o.id === id));
    if (indices.includes(-1)) throw invalid();
    return { indices, other };
  });
}

const labeledQuestions = z.object({
  questions: z.array(z.object({
    question: z.string().trim().min(1),
    multiSelect: z.boolean().nullish(),
    options: z.array(z.object({ label: z.string().min(1), description: z.string().optional() })).max(16),
  })).min(1).max(12),
});

export function parseLabeledQuestions(input: unknown): Question[] | undefined {
  const parsed = labeledQuestions.safeParse(input);
  if (!parsed.success) return;
  const rows = parsed.data.questions;
  if (new Set(rows.map(q => q.question)).size !== rows.length) return;
  return rows.map((row, i) => ({
    id: "q" + (i + 1), question: row.question, multiSelect: !!row.multiSelect,
    skippable: true, freeTextQuestionId: "q" + (i + 1),
    options: row.options.map((o, j) => ({ id: "o" + (j + 1), label: o.label,
      ...(o.description && { description: o.description }) })),
  }));
}

export async function claudeQuestionReply(
  request: { input: Record<string, unknown>; tool_use_id?: string }, requestId: string, ask?: AskNative,
) {
  const deny = { behavior: "deny", message: "No answer was submitted. Ask the user directly." };
  const questions = parseLabeledQuestions(request.input);
  if (!ask || !questions) return deny;
  const response = await ask("claude:" + requestId, questions);
  if (!response) return deny;
  const answers = new Map<string, string | string[]>();
  try {
    checkedAnswers(questions, response).forEach(({ indices, other }, i) => {
      const q = questions[i]!;
      const values = indices.map(index => q.options[index]!.label);
      if (other) values.push(other);
      if (values.length) answers.set(q.question, q.multiSelect ? values : values[0]!);
    });
  } catch { return deny; }
  if (!answers.size) return deny;
  return {
    behavior: "allow", updatedInput: { ...request.input, answers: Object.fromEntries(answers) },
    ...(request.tool_use_id && { toolUseID: request.tool_use_id }),
  };
}

const choice = z.object({ const: z.string(), title: z.string().optional(), description: z.string().optional() });
const values = z.array(z.string()).min(1);
const property = z.object({
  type: z.enum(["string", "boolean", "array"]), title: z.string().nullish(), description: z.string().nullish(),
  enum: values.optional(), oneOf: z.array(choice).min(1).optional(), format: z.string().nullish(),
  items: z.object({ enum: values.optional(), anyOf: z.array(choice).min(1).optional() }).optional(),
});
const acpForm = z.object({
  mode: z.literal("form"), message: z.string(),
  requestedSchema: z.object({ properties: z.record(z.string(), property), required: z.array(z.string()).nullish() }),
});

export function acpFormElicitationPresentation(params: unknown) {
  const { message, requestedSchema } = acpForm.parse(params);
  const fields = new Map(Object.entries(requestedSchema.properties));
  const required = new Set(requestedSchema.required);
  const invalid = () => new Error("Unsupported ACP form");
  for (const key of required) if (!fields.has(key)) throw invalid();
  const companions = new Set<string>();
  const rows = [...fields].map(([key, field]) => {
    const multiple = field.type === "array";
    const choices = multiple ? field.items?.anyOf : field.oneOf;
    const options = field.type === "boolean" ? [{ const: "true" }, { const: "false" }] :
      choices ?? (multiple ? field.items?.enum : field.enum)?.map(value => ({ const: value }));
    if (multiple && !options) throw invalid();
    const explicitOther = choices?.some(c => c.const === "other");
    const suffixes = explicitOther ? ["_other"] : required.has(key) ? [] : ["__other", "_custom", "_other"];
    const companion = options && field.type !== "boolean" ? suffixes.map(s => key + s).find(name => {
      const f = fields.get(name);
      return f?.type === "string" && !f.enum && !f.oneOf && !f.format && !required.has(name);
    }) : undefined;
    if (companion) companions.add(companion);
    const list: z.infer<typeof choice>[] = (options ?? []).filter(o => !(companion && explicitOther && o.const === "other"));
    if (list.length > 16 || (options && !list.length && !companion)) throw invalid();
    return { key, field, multiple, companion, explicitOther, list };
  }).filter(row => !companions.has(row.key));
  if (!rows.length || rows.length > 12) throw invalid();
  const questions: Question[] = rows.map(({ key, field, multiple, companion, list }, i) => {
    const id = "q" + (i + 1);
    const title = [i ? "" : message, field.title || key, field.description].filter(Boolean).join("\n\n");
    return {
      id, question: title, multiSelect: multiple, ...(field.title && { header: field.title }),
      ...(!required.has(key) && { skippable: true as const }),
      ...((companion || !list.length) && { freeTextQuestionId: id }),
      options: list.map((item, j) => ({ id: "o" + (j + 1), label: item.title || item.const,
        ...(item.description && { description: item.description }) })),
    };
  });
  return {
    body: { kind: "question", questions },
    reply(response: NativeAnswers | null) {
      if (!response) return { action: "cancel" };
      const content = new Map<string, unknown>();
      checkedAnswers(questions, response).forEach(({ indices, other }, i) => {
        const { key, field, multiple, list, companion, explicitOther } = rows[i]!;
        const selected = indices.map(index => list[index]!.const);
        if (other && companion) {
          content.set(companion, other);
          if (explicitOther) selected.push("other");
        } else if (other) selected.push(other);
        if (selected.length)
          content.set(key, multiple ? selected : field.type === "boolean" ? selected[0] === "true" : selected[0]);
      });
      return content.size ? { action: "accept", content: Object.fromEntries(content) } : { action: "cancel" };
    },
  };
}
