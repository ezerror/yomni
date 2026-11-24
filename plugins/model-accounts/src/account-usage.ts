import type { ModelAccountStatus } from "@yomni/contracts";
import {
  anthropicAccountStatus,
  openAiAccountStatus,
} from "@yomni/model-catalog";

const record = (raw: unknown): Record<string, any> =>
  raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, any>)
    : {};
const text = (raw: unknown) =>
  typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
function claims(token: unknown) {
  if (typeof token !== "string") return {};
  try {
    return record(
      JSON.parse(
        Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
      ),
    );
  } catch {
    return {};
  }
}
export function chatgptAccountId(token: unknown): string | undefined {
  return text(record(claims(token)["https://api.openai.com/auth"]).chatgpt_account_id);
}
/** Read only allowlisted public identity fields, never forward the credential or JWT. */
export function accountIdentity(
  credential: unknown,
): Partial<ModelAccountStatus> {
  const value = record(credential);
  const info = {
    ...claims(value.access),
    ...claims(value.idToken ?? value.id_token),
  };
  const auth = record(info["https://api.openai.com/auth"]);
  const profile = record(info["https://api.openai.com/profile"]);
  const identity = text(info.email) ?? text(profile.email);
  const plan = text(auth.chatgpt_plan_type);
  const picture = text(info.picture) ?? text(profile.picture);
  let avatarUrl: string | undefined;
  try {
    if (picture && new URL(picture).protocol === "https:") avatarUrl = picture;
  } catch {}
  return {
    ...(identity ? { identity } : {}),
    ...(plan ? { plan } : {}),
    ...(avatarUrl ? { avatarUrl } : {}),
  };
}

/** Provider endpoints belong to the authenticated provider adapter, never to renderer-supplied URLs. */
export async function readAccountUsage(
  vendorId: string,
  credential: unknown,
  signal: AbortSignal,
  request: typeof fetch = fetch,
): Promise<ModelAccountStatus> {
  const value = record(credential);
  const identity = accountIdentity(credential);
  const empty = { ...identity, observedAt: Date.now(), windows: [] };
  if (!text(value.access)) return { ...empty, state: "signed-out" };
  const openai = vendorId === "openai-codex" || vendorId === "openai";
  const anthropic = vendorId === "anthropic";
  if (!openai && !anthropic) return { ...empty, state: "unsupported" };
  const headers: Record<string, string> = {
    Authorization: `Bearer ${value.access}`,
    Accept: "application/json",
  };
  if (openai) {
    const accountId = text(value.accountId) ?? chatgptAccountId(value.access);
    if (accountId) headers["ChatGPT-Account-Id"] = accountId;
  } else headers["anthropic-beta"] = "oauth-2025-04-20";
  try {
    const response = await request(
      openai
        ? "https://chatgpt.com/backend-api/wham/usage"
        : "https://api.anthropic.com/api/oauth/usage",
      {
        headers,
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      },
    );
    if (!response.ok)
      return {
        ...empty,
        state: "unavailable",
        error:
          response.status === 401 || response.status === 403
            ? "auth"
            : response.status === 429
              ? "rate-limited"
              : "network",
      };
    const raw = await response.json();
    const snapshot = openai
      ? openAiAccountStatus(raw)
      : anthropicAccountStatus(raw);
    return { ...identity, ...snapshot };
  } catch {
    signal.throwIfAborted();
    return { ...empty, state: "unavailable", error: "network" };
  }
}
