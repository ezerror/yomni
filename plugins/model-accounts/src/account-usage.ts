import type { ModelAccountStatus, ModelResetCredit } from "@yomni/contracts";
import type { Credential, OAuthCredential } from "@earendil-works/pi-ai";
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
  return text(
    record(claims(token)["https://api.openai.com/auth"]).chatgpt_account_id,
  );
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

export function isChatgptUsageProvider(vendorId: string): boolean {
  return vendorId === "openai-codex" || vendorId === "openai";
}

function resetCount(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0
    ? raw
    : undefined;
}

function resetDate(raw: unknown): number | undefined {
  const value =
    typeof raw === "string"
      ? Date.parse(raw)
      : typeof raw === "number"
        ? raw * 1000
        : NaN;
  return value > 0 && value <= 8_640_000_000_000_000 ? value : undefined;
}

async function openAiResetCredits(
  usage: unknown,
  request: typeof fetch,
  init: RequestInit,
  now: number,
): Promise<ModelAccountStatus["resetCredits"]> {
  const count = resetCount(
    record(record(usage).rate_limit_reset_credits).available_count,
  );
  const summary = count === undefined ? undefined : { availableCount: count };
  if (count === 0) return summary;
  let details: Record<string, unknown>;
  try {
    const response = await request(
      "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits",
      init,
    );
    if (!response.ok) return summary;
    details = record(await response.json());
  } catch {
    return summary;
  }
  const availableCount = resetCount(details.available_count) ?? count;
  if (availableCount === undefined) return;
  if (!Array.isArray(details.credits)) return { availableCount };
  const cards = details.credits
    .flatMap((row): ModelResetCredit[] => {
      const card = record(row);
      if (
        card.status !== "available" ||
        card.reset_type !== "codex_rate_limits"
      )
        return [];
      const expiresAt =
        card.expires_at == null ? null : resetDate(card.expires_at);
      if (expiresAt === undefined || (expiresAt !== null && expiresAt <= now))
        return [];
      const grantedAt = resetDate(card.granted_at);
      return [{ expiresAt, ...(grantedAt ? { grantedAt } : {}) }];
    })
    .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
  return { availableCount, cards };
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
  const openai = isChatgptUsageProvider(vendorId);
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
    const init: RequestInit = {
      headers,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    };
    const response = await request(
      openai
        ? "https://chatgpt.com/backend-api/wham/usage"
        : "https://api.anthropic.com/api/oauth/usage",
      init,
    );
    if (!response.ok)
      return {
        ...empty,
        state: "unavailable",
        error:
          response.status === 403 && openai
            ? "forbidden"
            : response.status === 401 || response.status === 403
              ? "auth"
              : response.status === 429
                ? "rate-limited"
                : "network",
      };
    const raw = await response.json();
    const snapshot = openai
      ? openAiAccountStatus(raw)
      : anthropicAccountStatus(raw);
    const resetCredits = openai
      ? await openAiResetCredits(raw, request, init, snapshot.observedAt)
      : undefined;
    signal.throwIfAborted();
    return {
      ...identity,
      ...snapshot,
      ...(resetCredits ? { resetCredits } : {}),
    };
  } catch {
    signal.throwIfAborted();
    return { ...empty, state: "unavailable", error: "network" };
  }
}

const reauthorizationCodes = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
  "refresh_token_revoked",
]);

function reauthorizationRequired(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (
    error.message ===
    "Stored OpenAI OAuth credential does not contain an issued client ID; reconnect ChatGPT"
  )
    return true;
  // The OAuth providers expose the token endpoint's error body through Error.message.
  const payload =
    /^OpenAI (?:Codex token refresh|OAuth token request) failed \((?:400|401|403)\): (.*)$/s.exec(
      error.message,
    )?.[1];
  if (!payload) return false;
  try {
    const body = record(JSON.parse(payload));
    const code =
      text(record(body.error).code) ?? text(body.error) ?? text(body.code);
    return !!code && reauthorizationCodes.has(code);
  } catch {
    return false;
  }
}

export async function readChatgptAccountUsage(
  vendorId: string,
  stored: Credential | undefined,
  signal: AbortSignal,
  refresh: (
    credential: OAuthCredential,
  ) => Promise<OAuthCredential | undefined>,
  request: typeof fetch = fetch,
): Promise<ModelAccountStatus> {
  const unavailable = (error: "auth" | "network"): ModelAccountStatus => ({
    ...accountIdentity(stored),
    state: "unavailable",
    error,
    observedAt: Date.now(),
    windows: [],
  });
  if (stored?.type !== "oauth") return unavailable("auth");

  try {
    const usage =
      Date.now() >= stored.expires
        ? undefined
        : await readAccountUsage(vendorId, stored, signal, request);
    if (usage && usage.error !== "auth" && usage.error !== "forbidden")
      return usage;
    if (!stored.refresh) return usage ?? unavailable("auth");
    const renewed = await refresh(stored);
    return renewed
      ? readAccountUsage(vendorId, renewed, signal, request)
      : unavailable("auth");
  } catch (error) {
    signal.throwIfAborted();
    return unavailable(reauthorizationRequired(error) ? "auth" : "network");
  }
}
