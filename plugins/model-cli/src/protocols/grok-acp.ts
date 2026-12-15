import { z } from "zod";
import type { AcpDialect } from "./acp-runtime";
import { grokRpcFailure, grokTurn } from "./grok-turn";
import {
  acpFormElicitationPresentation, checkedAnswers, parseLabeledQuestions, type NativeAnswers,
} from "./native-questions";

const questionScope = z.object({ sessionId: z.string().min(1), toolCallId: z.string().min(1) });
const mcpForm = z.object({ serverName: z.string(), message: z.string() }).passthrough();

export function grokRequest(method: string, params: unknown) {
  const name = method.replace(/^_/, "");
  if (name === "x.ai/mcp/elicit") {
    const input = mcpForm.parse(params);
    const form = acpFormElicitationPresentation({
      ...input, message: [input.serverName, input.message].filter(Boolean).join(": "),
    });
    return {
      body: form.body,
      reply(response: NativeAnswers | null) {
        const { action, ...content } = form.reply(response);
        return { outcome: action, ...content };
      },
    };
  }
  if (name !== "x.ai/ask_user_question") return;
  questionScope.parse(params);
  const questions = parseLabeledQuestions(params);
  if (!questions) throw new Error("Invalid Grok question");
  return {
    body: { kind: "question", questions },
    reply(response: NativeAnswers | null) {
      if (!response) return { outcome: "cancelled" };
      // Grok allows a note alongside a selection, including for single-choice questions.
      const selected = checkedAnswers(questions, {
        kind: "answers", answers: response.answers.map(({ questionId, optionIds, other }) =>
          ({ questionId, optionIds, ...(!optionIds.length && other && { other }) })),
      });
      const answers = new Map<string, string | string[]>();
      const annotations = new Map<string, { notes: string }>();
      questions.forEach((q, index) => {
        const values = selected[index]!.indices.map(i => q.options[i]!.label);
        const notes = response.answers.find(answer => answer.questionId === q.id)?.other?.trim();
        if (notes) {
          annotations.set(q.question, { notes });
          if (!values.length) values.push("Other");
        }
        if (values.length) answers.set(q.question, q.multiSelect ? values : values[0]!);
      });
      if (!answers.size) throw new Error("No Grok question was answered");
      return {
        outcome: "accepted", answers: Object.fromEntries(answers),
        ...(annotations.size && { annotations: Object.fromEntries(annotations) }),
      };
    },
  };
}

const modelState = z.object({
  availableModels: z.array(z.object({
    modelId: z.string().min(1), name: z.string().min(1), _meta: z.record(z.unknown()).optional(),
  })).min(1),
});
const effort = z.object({
  id: z.string().min(1).optional(), value: z.string().min(1), label: z.string().min(1).optional(),
  default: z.boolean().optional(),
});

function reasoningOptions(meta?: Record<string, unknown>) {
  if (meta?.supportsReasoningEffort !== true) return [];
  const listed = Array.isArray(meta.reasoningEfforts) ? meta.reasoningEfforts : [];
  const valid = listed.flatMap(raw => {
    const entry = effort.safeParse(typeof raw === "string" ? { value: raw } : raw);
    return entry.success ? [entry.data] : [];
  });
  if (!valid.length) valid.push(...["minimal", "low", "medium", "high", "xhigh"].map(value => ({ value })));
  const current = valid.find(entry =>
    meta.reasoningEffort === undefined ? entry.default === true : entry.value === meta.reasoningEffort);
  return valid.map(entry => {
    const id = entry.id ?? entry.value;
    const label = entry.label ?? (id === "xhigh" ? "X-High" : id[0]!.toUpperCase() + id.slice(1));
    return { id, label, ...(entry === current && { isDefault: true }) };
  });
}

export const grokExtensions: NonNullable<AcpDialect["extensions"]> = {
  promptIdentity: true,
  turn: grokTurn,
  rpcFailure: grokRpcFailure,
  settle(method, params) {
    if (method.replace(/^_/, "") !== "x.ai/exit_plan_mode") return;
    const plan = questionScope.extend({planContent: z.string().nullish()}).parse(params);
    const text = plan.planContent?.trim();
    return {
      reply: {
        outcome: "abandoned",
        feedback: "Stop here and wait for the user's feedback or a later instruction to implement the plan.",
      },
      ...(text && {text}),
    };
  },
  question: grokRequest,
  async authenticate(rpc, handshake) {
    const methods = handshake.authMethods?.map(method => method.id) ?? [];
    const methodId = process.env.XAI_API_KEY?.trim() && methods.includes("xai.api_key")
      ? "xai.api_key" : methods.includes("cached_token") ? "cached_token" : undefined;
    if (methodId) await rpc.request("authenticate", { methodId });
  },
  async catalog(rpc, handshake) {
    let state = modelState.safeParse(handshake._meta?.modelState);
    if (!state.success) {
      const reply = await rpc.request<{ result?: unknown; error?: unknown }>("x.ai/models/list", {});
      state = modelState.safeParse(reply?.error == null ? reply?.result : undefined);
    }
    if (!state.success) throw new Error("Grok did not list its models");
    return state.data.availableModels.map(model => ({
      id: model.modelId, name: model.name, images: handshake.agentCapabilities?.promptCapabilities?.image === true,
      reasoningEfforts: [], reasoningOptions: reasoningOptions(model._meta),
    }));
  },
};
