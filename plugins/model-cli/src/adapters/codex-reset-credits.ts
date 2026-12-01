import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import type {
  AgentConnection,
  CliResetOutcome,
  ConnectionInspection,
} from "@yomni/contracts/model-cli";
import { z } from "zod";
import { readJson, writeJson } from "../atomic-json";
import type { AgentRpc } from "./codex-rpc";

const quotaSchema = z.object({
  accountId: z.string().min(1).nullish(),
  rateLimitResetCredits: z
    .object({
      availableCount: z.number().int().nonnegative(),
      credits: z.array(z.unknown()).nullish(),
    })
    .nullish(),
});
const creditSchema = z.object({
  id: z.string().min(1),
  status: z.literal("available"),
  resetType: z.literal("codexRateLimits"),
  expiresAt: z.number().int().positive().max(8_640_000_000_000).nullish(),
  grantedAt: z.number().int().positive().max(8_640_000_000_000).nullish(),
});
const accountSchema = z.object({
  userId: z.string().min(1).nullish(),
  account: z.object({
    type: z.literal("chatgpt"),
    email: z.string().min(1).nullish(),
  }),
});

function snapshot(account: unknown, quota: unknown) {
  const parsed = quotaSchema.safeParse(quota);
  const identity = accountSchema.safeParse(account);
  if (!identity.success || !parsed.success) return;
  const { accountId, rateLimitResetCredits } = parsed.data;
  if (!rateLimitResetCredits) return;
  const user =
    identity.data.userId ?? identity.data.account.email?.toLowerCase();
  const { availableCount, credits } = rateLimitResetCredits;
  const now = Date.now();
  const available = (credits ?? [])
    .flatMap((row) => {
      const result = creditSchema.safeParse(row);
      if (!result.success) return [];
      const expiresAt = result.data.expiresAt
        ? result.data.expiresAt * 1000
        : null;
      const grantedAt = result.data.grantedAt
        ? result.data.grantedAt * 1000
        : undefined;
      return expiresAt === null || expiresAt > now
        ? [
            {
              id: result.data.id,
              expiresAt,
              ...(grantedAt ? { grantedAt } : {}),
            },
          ]
        : [];
    })
    .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
  const first = available[0];
  return {
    accountKey:
      accountId && user ? JSON.stringify([accountId, user]) : undefined,
    summary: {
      availableCount,
      ...(first?.expiresAt ? { nextExpiresAt: first.expiresAt } : {}),
      ...(credits
        ? { cards: available.map(({ id: _id, ...card }) => card) }
        : {}),
    },
    creditId: first?.id,
    canRedeem:
      availableCount > 0 &&
      (available.length > 0 ||
        credits == null ||
        credits.length < availableCount),
  };
}

type Attempt = { idempotencyKey: string; creditId?: string };
type Offer = {
  token: string;
  accountKey: string;
  executable: string;
  creditId: string | undefined;
  retry: boolean;
};

/** Keep credit and account IDs on the provider side and retain ambiguous redemptions for retry. */
export class CodexResetCredits {
  private readonly offers = new Map<string, Offer>();
  private readonly redeeming = new Set<string>();
  constructor(private readonly root: string) {}

  private ledger(accountKey: string) {
    const key = createHash("sha256").update(accountKey).digest("hex");
    return join(this.root, "codex-reset-attempts", key + ".json");
  }

  invalidate(id: string) {
    this.offers.delete(id);
  }

  async inspect(connection: AgentConnection, account: unknown, quota: unknown) {
    const value = snapshot(account, quota);
    const accountKey = value?.accountKey;
    const attempt = accountKey
      ? await readJson<Attempt | undefined>(this.ledger(accountKey), undefined)
      : undefined;
    let resetOffer: ConnectionInspection["resetOffer"];
    if (accountKey && (attempt || value?.canRedeem)) {
      const creditId = attempt ? attempt.creditId : value?.creditId;
      const retry = !!attempt;
      const old = this.offers.get(connection.id);
      const token =
        old?.accountKey === accountKey &&
        old.executable === connection.executable &&
        old.creditId === creditId &&
        old.retry === retry
          ? old.token
          : randomUUID();
      this.offers.set(connection.id, {
        token,
        accountKey,
        executable: connection.executable,
        creditId,
        retry,
      });
      resetOffer = { token, retry };
    } else {
      this.invalidate(connection.id);
    }
    return { summary: value?.summary, resetOffer };
  }

  async redeem(
    connection: AgentConnection,
    token: string,
    connect: () => Promise<AgentRpc>,
  ): Promise<CliResetOutcome> {
    const offer = this.offers.get(connection.id);
    if (offer?.token !== token || offer.executable !== connection.executable)
      return "refresh-required";
    if (this.redeeming.has(offer.accountKey)) return "retry";
    this.redeeming.add(offer.accountKey);
    const ledger = this.ledger(offer.accountKey);
    let rpc: AgentRpc | undefined;
    try {
      rpc = await connect();
      const account = await rpc.request("account/read", {
        refreshToken: false,
      });
      const quota = await rpc.request("account/rateLimits/read", {});
      const value = snapshot(account, quota);
      if (this.offers.get(connection.id)?.token !== token)
        return "refresh-required";
      if (value?.accountKey !== offer.accountKey) {
        this.invalidate(connection.id);
        return "refresh-required";
      }
      let attempt = await readJson<Attempt | undefined>(ledger, undefined);
      if (
        !!attempt !== offer.retry ||
        (attempt && attempt.creditId !== offer.creditId)
      )
        return "refresh-required";
      if (!attempt) {
        if (!value.canRedeem || value.creditId !== offer.creditId)
          return "refresh-required";
        attempt = {
          idempotencyKey: randomUUID(),
          ...(offer.creditId ? { creditId: offer.creditId } : {}),
        };
        await writeJson(ledger, attempt);
      }
      const response = await rpc.request(
        "account/rateLimitResetCredit/consume",
        attempt,
      );
      const outcome = response?.outcome;
      if (
        outcome !== "reset" &&
        outcome !== "alreadyRedeemed" &&
        outcome !== "nothingToReset" &&
        outcome !== "noCredit"
      )
        return "retry";
      await rm(ledger, { force: true });
      this.invalidate(connection.id);
      if (outcome === "nothingToReset") return "nothing-to-reset";
      if (outcome === "noCredit") return "no-credit";
      return "reset";
    } catch {
      return "retry";
    } finally {
      rpc?.close();
      this.redeeming.delete(offer.accountKey);
    }
  }
}
