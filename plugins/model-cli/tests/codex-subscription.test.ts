import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { codexSubscriptionToken } from "../src/adapters/codex-subscription";

const credential = (expires: number, account = "fixture-account") => ({
  tokens: {
    account_id: "fixture-account",
    access_token: `header.${Buffer.from(JSON.stringify({ exp: expires, "https://api.openai.com/auth": { chatgpt_account_id: account } })).toString("base64url")}.signature`,
  },
});

it("reads the CLI-owned credential on each use and refreshes only expired tokens", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-subscription-"));
  try {
    const fresh = credential(Math.floor(Date.now() / 1000) + 3600);
    await writeFile(join(root, "auth.json"), JSON.stringify(fresh));
    const refresh = vi.fn(async () => {
      await writeFile(join(root, "auth.json"), JSON.stringify(fresh));
    });
    expect(await codexSubscriptionToken(root, refresh)).toBe(
      fresh.tokens.access_token,
    );
    expect(refresh).not.toHaveBeenCalled();
    await writeFile(join(root, "auth.json"), JSON.stringify(credential(1)));
    expect(await codexSubscriptionToken(root, refresh)).toBe(
      fresh.tokens.access_token,
    );
    expect(refresh).toHaveBeenCalledOnce();
    await writeFile(
      join(root, "auth.json"),
      JSON.stringify(credential(9999999999, "another-account")),
    );
    await expect(codexSubscriptionToken(root, refresh)).rejects.toThrow(
      "Sign in",
    );
    await writeFile(
      join(root, "auth.json"),
      JSON.stringify({ OPENAI_API_KEY: "fixture-key" }),
    );
    await expect(codexSubscriptionToken(root, refresh)).rejects.toThrow(
      "subscription",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("does not accept an expired credential after a failed refresh", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-subscription-expired-"));
  try {
    await writeFile(join(root, "auth.json"), JSON.stringify(credential(1)));
    await expect(codexSubscriptionToken(root, async () => {})).rejects.toThrow(
      "expired",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
