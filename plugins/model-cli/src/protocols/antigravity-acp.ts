import { z } from "zod";
import type { AcpDialect } from "./acp-runtime";
import { acpModels, acpReasoningOptions, currentAcpModel, modelMenu, type AcpSession } from "./acp-session";
import { commandResult, type AcpToolFormat } from "./acp-tool-format";
import { acpFormElicitationPresentation, checkedAnswers } from "./native-questions";
import { antigravityNotice, antigravityRpcFailure } from "./antigravity-notices";

const levels = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const suffix = new RegExp("^(.+)-(" + levels.join("|") + ")$");
type Listed = { id: string; efforts: readonly { value: string }[] };

// Saved sessions may name a concrete variant even though the live model
// selector now exposes a family and a separate thought-level selector.
export function antigravityListedFamilySelection(
  selected: { model: string; effort?: string | undefined }, listed: readonly Listed[],
) {
  const match = suffix.exec(selected.model);
  if (!match || listed.some(m => m.id === selected.model)) return null;
  const model = match[1]!;
  const effort = selected.effort ?? match[2]!;
  const values = listed.find(m => m.id === model)?.efforts.map(item => item.value);
  if (!values?.includes(match[2]!) || !values.includes(effort)) return null;
  return { ...selected, model, effort };
}

function catalog(session: AcpSession) {
  const available = new Map((session.models?.availableModels ?? []).map(m => [m.modelId, m.name]));
  const families = new Map<string, number>();
  for (const id of available.keys()) {
    const family = suffix.exec(id)?.[1];
    if (family && !available.has(family)) families.set(family, (families.get(family) ?? 0) + 1);
  }
  const choices = new Map<string, string>();
  const config = modelMenu(session);
  for (const { id, name } of acpModels(session)) {
    const family = suffix.exec(id)?.[1];
    if (!config && family && (families.get(family) ?? 0) > 1) {
      if (!choices.has(family)) choices.set(family, name.replace(/\s*\([^()]+\)$/, ""));
    } else choices.set(id, name);
  }
  const current = currentAcpModel(session);
  const live = acpReasoningOptions(session);
  return [...choices].map(([id, name]) => {
    const variants = available.has(id) ? [] : levels.flatMap(value => {
      const variant = id + "-" + value;
      const label = available.get(variant);
      return label ? [{ id:value, label:/\(([^()]+)\)$/.exec(label)?.[1] ?? value,
        ...(current === variant && { isDefault:true }) }] : [];
    });
    return { id, name, reasoningEfforts: [], reasoningOptions: id === current && live.length ? live : variants };
  });
}

const question = z.object({
  toolCall: z.object({ title: z.string().optional() }),
  options: z.array(z.object({ optionId:z.string().min(1), name:z.string().trim().min(1) })).min(1).max(16),
});

export const antigravityExtensions: NonNullable<AcpDialect["extensions"]> = {
  replyNotice: antigravityNotice,
  rpcFailure: antigravityRpcFailure,
  sessionModels: catalog,
  selection(session, model, effort) {
    const menu = catalog(session);
    const listed = menu.map(m => ({ id:m.id, efforts:m.reasoningOptions.map(o => ({value:o.id})) }));
    const target = antigravityListedFamilySelection({ model, effort }, listed) ?? { model, effort };
    const row = menu.find(m => m.id === target.model);
    if (menu.length && !row) throw new Error("Selected model is unavailable. Refresh the CLI model list.");
    if (!modelMenu(session) && row && row.reasoningOptions.length &&
        !session.models?.availableModels.some(m => m.modelId === target.model)) {
      const level = target.effort ?? row.reasoningOptions.find(o => o.isDefault)?.id;
      if (!level || !row.reasoningOptions.some(o => o.id === level))
        throw new Error("Choose an available thinking level for this CLI model.");
      return { model: target.model + "-" + level };
    }
    return target;
  },
  question(method, input) {
    if (!input || typeof input !== "object") return;
    const params = input as Record<string, any>;
    if (method === "elicitation/create" && params.mode === "form" &&
        typeof params.message === "string" && /^The agent has (?:a question|\d+ questions)\.$/.test(params.message))
      return acpFormElicitationPresentation({ ...params, message: "" });
    if (method !== "session/request_permission" || typeof params.toolCall?.toolCallId !== "string" ||
        !params.toolCall.toolCallId.startsWith("interaction_")) return;
    const { toolCall, options } = question.parse(params);
    if (new Set(options.map(o => o.optionId)).size !== options.length) throw new Error("Ambiguous question");
    const questions = [{ id:"q1", question:toolCall.title || "Question", multiSelect:false,
      options: options.map((o, i) => ({ id:"o" + (i + 1), label:o.name })) }];
    return {
      body: { kind:"question", questions },
      reply(response) {
        if (!response) return { outcome: { outcome:"cancelled" } };
        const index = checkedAnswers(questions, response)[0]!.indices[0]!;
        return { outcome: { outcome:"selected", optionId:options[index]!.optionId } };
      },
    };
  },
};

export const antigravityToolFormat: AcpToolFormat = {
  normalize(update) {
    const input = update.rawInput;
    const command = input?.CommandLine ?? input?.command_line ?? input?.commandLine;
    const cwd = input?.Cwd ?? input?.WorkingDirectory ?? input?.working_dir ?? input?.workingDir ?? input?.cwd;
    return { ...update, ...(update.kind === "execute" && { title:"execute" }),
      ...(typeof command === "string" && { rawInput: { command, ...(typeof cwd === "string" && { cwd }) } }) };
  },
  result(status, raw, blocks) {
    const output = raw as Record<string, unknown> | null;
    const stdout = output?.combinedOutput ?? output?.combined_output ?? output?.stdout;
    return commandResult(status, { stdout, stderr:output?.stderr,
      exitCode:output?.exitCode ?? output?.exit_code }, blocks);
  },
};
