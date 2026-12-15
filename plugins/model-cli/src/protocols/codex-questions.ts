import { z } from "zod";
import type { AgentRpc, RpcId, RpcMessage } from "../transport/stdio-rpc";
import { acpFormElicitationPresentation, checkedAnswers, type AskNative } from "./native-questions";

const userInput = "item/tool/requestUserInput";
const elicitation = "mcpServer/elicitation/request";
const requestSchema = z.object({
  itemId: z.string().min(1),
  questions: z.array(z.object({
    id: z.string().min(1),
    header: z.string().optional(),
    question: z.string().optional(),
    isSecret: z.literal(false).optional(),
    isOther: z.boolean().optional(),
    options: z.array(z.object({
      label: z.string().min(1), description: z.string().optional(), isOther: z.boolean().optional(),
    })).max(16).nullish(),
  })).min(1).max(12),
});

async function userReply(params: unknown, key: string, ask: AskNative, signal: AbortSignal) {
  const { questions: rows } = requestSchema.parse(params);
  if (new Set(rows.map(row => row.id)).size !== rows.length) return;
  const questions = rows.map((row, index) => {
    const id = "q" + (index + 1);
    const question = row.question?.trim() || row.header?.trim();
    if (!question) throw new Error("Empty Codex question");
    const choices = (row.options ?? []).filter(option => !option.isOther);
    const free = !choices.length || row.isOther || row.options?.some(option => option.isOther);
    return {
      id, question, multiSelect: false,
      ...(free && { freeTextQuestionId: id }),
      options: choices.map((option, i) => ({
        id: "o" + (i + 1), label: option.label, ...(option.description && { description: option.description }),
      })),
    };
  });
  const response = await ask(key, questions, signal);
  if (!response) return;
  const replies = checkedAnswers(questions, response).map(({ indices, other }, i) => {
    const value = other || questions[i]!.options[indices[0]!]!.label;
    return [rows[i]!.id, { answers: [value] }] as const;
  });
  return { answers: Object.fromEntries(replies) };
}

const decline = { action: "decline", content: null, _meta: null };
async function formReply(params: Record<string, any>, key: string, ask: AskNative, signal: AbortSignal) {
  // An MCP action approval or URL flow cannot be settled by a question card.
  if (params.mode !== "form" || params._meta?.codex_approval_kind ||
      typeof params.serverName !== "string" || typeof params.message !== "string") return decline;
  const form = acpFormElicitationPresentation({
    ...params, message: [params.serverName, params.message].filter(Boolean).join(": "),
  });
  return form.reply(await ask(key, form.body.questions, signal));
}

/** Per-turn server requests can outlive individual tool rows. Keep delivery keyed by the typed RPC id. */
export class CodexQuestions {
  private readonly pending = new Map<RpcId, AbortController>();
  private readonly seen = new Set<RpcId>();
  private closed = false;

  constructor(
    private readonly rpc: AgentRpc,
    private readonly signal: AbortSignal,
    private readonly ask: AskNative | undefined,
  ) {}

  /** Withdraw immediately, even when the consumer is paused on another
   * tool. Remember a queued question's typed ID so it cannot reopen. */
  receive(message: RpcMessage, thread: string, turn: string) {
    const { id, method, params = {} } = message;
    if (id !== undefined) return;
    if (method === "connection/closed") return this.close();
    if (!turn || params._meta?.isReplay || (params.turnId != null && params.turnId !== turn)) return;
    if (method === "turn/completed" && params.turn?.id === turn && (!params.threadId || params.threadId === thread))
      return this.close();
    if (method === "serverRequest/resolved" && params.threadId === thread) {
      this.seen.add(params.requestId);
      this.pending.get(params.requestId)?.abort();
    }
  }

  handle(message: RpcMessage, thread: string, turn: string): boolean {
    const { id, method, params = {} } = message;
    if (method === "serverRequest/resolved" && id === undefined) return true;
    if (id === undefined || (method !== userInput && method !== elicitation)) return false;
    if (this.closed || this.signal.aborted || this.seen.has(id)) return true;
    this.seen.add(id);
    const controller = new AbortController();
    this.pending.set(id, controller);
    const signal = AbortSignal.any([controller.signal, this.signal]);
    const key = JSON.stringify(["codex", thread, turn, id]);
    const answer = async () => {
      let result: object | undefined;
      if (this.ask && params.threadId === thread && params.turnId === turn && id !== null) {
        try {
          result = method === userInput
            ? await userReply(params, key, this.ask, signal)
            : await formReply(params, key, this.ask, signal);
        } catch {
          // Never send input values, validation internals, or a guessed answer on failure.
        }
      }
      if (signal.aborted) return;
      if (result) this.rpc.reply(id, result);
      else if (method === elicitation) this.rpc.reply(id, decline);
      else this.rpc.reject(id, "No answer was submitted. Ask the user directly.");
    };
    void answer().finally(() => this.pending.delete(id))
      .catch(() => { if (!signal.aborted) this.rpc.close(); });
    return true;
  }

  close() {
    this.closed = true;
    for (const pending of this.pending.values()) pending.abort();
    this.pending.clear();
  }
}
