import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { acpModels, acpReasoningOptions, type AcpSession } from "./acp-session";
import type { AcpDialect } from "./acp-runtime";
import type { AcpToolFormat } from "./acp-tool-format";
import { checkedAnswers, type NativeAnswers } from "./native-questions";
import { withCursorOpeningRule } from "./cursor-opening-rule";

export function cursorConfigDir() {
  const dir = process.env.CURSOR_CONFIG_DIR?.trim();
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  if (dir && isAbsolute(dir)) return dir;
  return xdg && isAbsolute(xdg) ? join(xdg,"cursor") : join(homedir(),".cursor");
}

const text = z.string().min(1);
const catalog = z.object({ models: z.array(z.object({
  value: text, name: text, configOptions: z.array(z.unknown()).nullish(),
})).min(1) });
const choice = z.object({value:text,name:text});
const option = z.object({
  type: z.literal("select"), id: text, category: text, currentValue: text,
  options: z.array(z.union([choice,z.object({group:text,options:z.array(choice)})])),
});
const questions = z.object({ questions: z.array(z.object({
  id:text, prompt:text, allowMultiple:z.boolean().nullish(),
  options:z.array(z.object({id:text,label:text})).min(1),
})).min(1) });
const permission = z.object({
  toolCall:z.object({title:text.nullish(),content:z.array(z.unknown()).nullish()}),
  options:z.array(z.object({optionId:text,name:text})).min(1),
});
const skip = "__ask_question_skip__";
const cancelled = () => ({outcome:{outcome:"cancelled"}});
const reports = new Set(["cursor/task","cursor/update_todos","cursor/generate_image"]);

function cursorQuestion(method:string, params:unknown) {
  const fallback = method === "session/request_permission";
  if (!fallback && method !== "cursor/ask_question") return;
  const options = z.object({options:z.array(z.unknown())}).safeParse(params);
  if (fallback && !options.data?.options.some(item => (item as {optionId?:unknown} | null)?.optionId === skip)) return;
  const items = fallback ? (() => {
    const {toolCall,options} = permission.parse(params);
    const body = toolCall.content?.map(item=>z.object({type:z.literal("content"),
      content:z.object({type:z.literal("text"),text})}).safeParse(item).data).find(Boolean);
    return [{id:"answer",question:body?.content.text ?? toolCall.title ?? "Choose an option",multiSelect:false,
      options:options.map(({optionId,name})=>({id:optionId,label:name}))}];
  })() : questions.parse(params).questions.map(q=>({
    id:q.id,question:q.prompt,multiSelect:q.allowMultiple ?? false,options:q.options,
  }));
  if (new Set(items.map(q=>q.id)).size !== items.length ||
      items.some(q=>new Set(q.options.map(o=>o.id)).size !== q.options.length))
    throw new Error("Ambiguous question or option");
  return {
    body:{kind:"question",questions:items},
    reply(response: NativeAnswers | null) {
      if (!response) return cancelled();
      checkedAnswers(items,response);
      if (fallback) return {outcome:{outcome:"selected",optionId:response.answers[0]!.optionIds[0]}};
      return {outcome:{outcome:"answered",answers:response.answers.map(a=>({
        questionId:a.questionId,selectedOptionIds:a.optionIds,
      }))}};
    },
  };
}

// Prefer the longest advertised ID. A trailing "-fast" can be part of a model name.
const modifiers = /^(-thinking)?(?:-(none|minimal|low|medium|high|xhigh|extra-high|max))?(-fast)?$/;
export function cursorSelection(session:AcpSession, requested:string, effort?:string) {
  const listed = acpModels(session).map(model=>model.id).sort((a,b)=>b.length-a.length);
  const id = requested === "auto" ? "default" : requested;
  const legacy = /^claude-(\d+(?:\.\d+)?)-([a-z]+)(-(?:none|minimal|low|medium|high|xhigh|extra-high|max))?(-thinking)?$/.exec(id);
  const names = [id,id.replace(/^cursor-/,"")];
  if (legacy) names.push("claude-"+legacy[2]+"-"+legacy[1]!.replace(".","-")+(legacy[4]??"")+(legacy[3]??""));
  for (const name of names) {
    for (const model of listed) {
      if (!name.startsWith(model)) continue;
      const suffix = modifiers.exec(name.slice(model.length));
      if (!suffix) continue;
      const level = effort ?? suffix[2];
      return {model,effort:level==="xhigh"?"extra-high":level,
        ...(name!==model && {options:{thinking:String(!!suffix[1]),fast:String(!!suffix[3])}})};
    }
  }
  throw new Error("Refresh Cursor models and select an available model.");
}

export const cursorExtensions: NonNullable<AcpDialect["extensions"]> = {
  aroundOpen:withCursorOpeningRule,
  nativeRoot:cursorConfigDir,
  clientMeta:{parameterizedModelPicker:true},
  selection:cursorSelection,
  question:cursorQuestion,
  settle(method,params) {
    if (reports.has(method)) return {reply:{}};
    if (method === "cursor/ask_question" && questions.parse(params).questions.length > 4)
      return {reply:{outcome:{outcome:"skipped",reason:"Ask at most four questions at once."}}};
    if (method !== "cursor/create_plan") return;
    const plan = z.object({plan:z.string().nullish(),overview:z.string().nullish()}).parse(params);
    const content = plan.plan?.trim() || plan.overview?.trim();
    return {reply:{outcome:{outcome:"accepted"}},...(content && {text:content})};
  },
  async catalog(rpc,handshake) {
    const result = catalog.safeParse(await rpc.request("cursor/list_available_models",{}));
    if (!result.success) throw new Error("Cursor did not list its models");
    return result.data.models.map(model=>{
      const configOptions = (model.configOptions ?? []).flatMap(raw=>{
        const parsed = option.safeParse(raw);
        return parsed.success ? [parsed.data] : [];
      });
      return {id:model.value,name:model.name,images:handshake.agentCapabilities?.promptCapabilities?.image === true,
        reasoningEfforts:[],reasoningOptions:acpReasoningOptions({sessionId:"",configOptions})};
    });
  },
};

export const cursorToolFormat: AcpToolFormat = {
  normalize(update) {
    if (!Array.isArray(update.content)) return update;
    return {...update,content:update.content.map(item =>
      item?.type === "diff" && item.oldText === "-- /dev/null" && typeof item.newText === "string"
        ? {...item,oldText:null,newText:item.newText.replace(/^\+\+ b\/[^\n]*\n?/,"")} : item)};
  },
};
