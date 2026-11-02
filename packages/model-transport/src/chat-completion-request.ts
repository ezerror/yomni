import type { RetryGate } from "./retry-gate";
type RecoveryBudgetPort = Pick<RetryGate, "request">;
import { fetchModel } from "./model-transport";

type TokenParameter = "max_tokens" | "max_completion_tokens";
const tokenParameters = new Map<string, TokenParameter>();

/** Negotiate only after an explicit parameter rejection, before a stream is accepted. */
export async function fetchChatCompletion(
  url: string,
  init: RequestInit,
  body: Record<string, unknown>,
  maxOutputTokens?: number,
  recovery?: RecoveryBudgetPort,
): Promise<Response> {
  const key = `${url}\0${String(body.model)}`;
  const parameter =
    tokenParameters.get(key) ??
    (body.max_completion_tokens === undefined
      ? "max_tokens"
      : "max_completion_tokens");
  const send = (field: TokenParameter) =>
    fetchModel(
      url,
      {
        ...init,
        body: JSON.stringify({
          ...body,
          ...(maxOutputTokens
            ? {
                max_tokens: undefined,
                max_completion_tokens: undefined,
                [field]: maxOutputTokens,
              }
            : {}),
        }),
      },
      2,
      recovery,
    );
  let response = await send(parameter);
  if (!maxOutputTokens || response.status !== 400) return response;
  const detail = (await response
    .clone()
    .json()
    .catch(() => undefined)) as
    | { error?: { code?: string; param?: string; message?: string } }
    | undefined;
  const replacement =
    parameter === "max_tokens" ? "max_completion_tokens" : "max_tokens";
  if (
    detail?.error?.code !== "unsupported_parameter" ||
    detail.error.param !== parameter ||
    !detail.error.message?.includes(replacement) ||
    (recovery && !(await recovery.request("token-parameter")))
  )
    return response;
  await response.body?.cancel();
  response = await send(replacement);
  if (response.ok) {
    if (tokenParameters.size >= 64)
      tokenParameters.delete(tokenParameters.keys().next().value!);
    tokenParameters.set(key, replacement);
  }
  return response;
}
