import { z } from "zod";
import type { DiagnosticEvent, TokenUsage } from "@yomni/contracts";
import type { AcpDialect } from "./acp-runtime";
import { AcpAgentError } from "../transport/acp/acp-errors";

const count = z.number().int().safe().nonnegative();
const usage = z.object({
  input_tokens: count,
  output_tokens: count.default(0),
  cache_read_input_tokens: count.default(0),
  cache_creation_input_tokens: count.default(0),
});
const modelState = z.object({
  currentModelId: z.string().optional(),
  availableModels: z.array(
    z.object({
      modelId: z.string(),
      _meta: z.object({ totalContextTokens: count.optional() }).optional(),
    }),
  ),
});
function windowSize(input: unknown) {
  const models = modelState.safeParse(input).data;
  const selected = models?.availableModels.find(
    (m) => m.modelId === models.currentModelId,
  );
  return (
    selected?._meta?.totalContextTokens ||
    models?.availableModels.find((m) => m._meta?.totalContextTokens)?._meta
      ?.totalContextTokens
  );
}

// Do not include hook names, policy text, prompt data or provider messages.
function failure(
  reason: string,
  category?: unknown,
): DiagnosticEvent | undefined {
  if (reason === "cancelled" && category === "HookDenied")
    return {
      level: "error",
      operation: "cli.grok.hook-denied",
      code: "MODEL_RESPONSE_REFUSED",
    };
  if (reason === "rate_limit")
    return {
      level: "error",
      operation: "cli.grok.rate-limit",
      code: "MODEL_CONNECTION_RATE_LIMIT",
      status: 429,
    };
  if (reason === "error")
    return {
      level: "error",
      operation: "cli.grok.provider",
      code: "MODEL_CONNECTION_UNAVAILABLE",
    };
}
export function grokRpcFailure(error: unknown) {
  if (error instanceof AcpAgentError)
    return failure(error.code === -32003 ? "rate_limit" : "error");
}

type Turn = NonNullable<NonNullable<AcpDialect["extensions"]>["turn"]>;
export const grokTurn: Turn = ({ session, handshake, promptId }) => {
  let budget =
    windowSize(session.models) ?? windowSize(handshake._meta?.modelState);
  let latest: TokenUsage | undefined;
  return (method, params) => {
    if (method === "yomni/completed")
      return {
        failure: failure(params.stopReason, params._meta?.cancellationCategory),
      };
    const name = method.replace(/^_/, "");
    if (name === "x.ai/models/update") {
      const size = windowSize(params);
      if (size) budget = size;
      else return;
    } else {
      if (params.sessionId !== session.sessionId) return;
      if (name === "x.ai/session/prompt_complete") {
        if (params.promptId === promptId)
          return {
            failure: failure(params.stopReason, params.cancellationCategory),
          };
        return;
      }
      if (
        ![
          "session/update",
          "x.ai/session_notification",
          "x.ai/session/update",
        ].includes(name)
      )
        return;
      const u = params.update;
      if (u?.sessionUpdate === "turn_completed" && u.prompt_id === promptId)
        return {
          failure: failure(u.stop_reason, params._meta?.cancellationCategory),
        };
      if (
        u?.sessionUpdate !== "response_completed" ||
        (u.prompt_id != null && u.prompt_id !== promptId)
      )
        return;
      const parsed = usage.safeParse(u.usage).data;
      if (!parsed) return;
      const inputTokens =
        parsed.input_tokens +
        parsed.cache_read_input_tokens +
        parsed.cache_creation_input_tokens;
      if (!Number.isSafeInteger(inputTokens)) return;
      latest = {
        inputTokens,
        outputTokens: parsed.output_tokens,
        cacheReadTokens: parsed.cache_read_input_tokens,
        cacheWriteTokens: parsed.cache_creation_input_tokens,
      };
    }
    if (latest && budget)
      return {
        context: {
          type: "context-usage",
          phase: "end",
          inputTokens: latest.inputTokens,
          inputBudget: budget,
          usage: latest,
        },
      };
  };
};
