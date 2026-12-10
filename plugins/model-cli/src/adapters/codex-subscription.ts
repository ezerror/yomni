import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Model, Api } from "@earendil-works/pi-ai";
import type { AgentModel, ReasoningEffort } from "@yomni/contracts";
import { PiModelAdapter, type ModelAdapter } from "@yomni/model-transport";

async function readGrant(home: string) {
  try {
    const raw = JSON.parse(await readFile(join(home, "auth.json"), "utf8"));
    const token = raw.tokens?.access_token;
    if (typeof token !== "string" || typeof raw.tokens?.account_id !== "string")
      throw new Error();
    const claims = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
    );
    if (
      claims["https://api.openai.com/auth"]?.chatgpt_account_id !==
      raw.tokens.account_id
    )
      throw new Error();
    return { token, expires: Number(claims.exp) * 1000 };
  } catch {
    throw new Error(
      "Sign in to the Codex CLI with a ChatGPT subscription, then refresh this model source.",
    );
  }
}

export async function hasCodexSubscription(home: string) {
  return readGrant(home).then(
    () => true,
    () => false,
  );
}

/** Reads the CLI-owned credential on use. Never copies it into Yomni storage. */
export async function codexSubscriptionToken(
  home: string,
  refresh: () => Promise<void>,
): Promise<string> {
  let credential = await readGrant(home);
  if (
    !Number.isFinite(credential.expires) ||
    credential.expires < Date.now() + 60_000
  ) {
    await refresh();
    credential = await readGrant(home);
    if (
      !Number.isFinite(credential.expires) ||
      credential.expires <= Date.now()
    )
      throw new Error(
        "The Codex subscription has expired. Sign in again and refresh this model source.",
      );
  }
  return credential.token;
}

export function codexSubscriptionAdapter(
  metadata: AgentModel,
  reasoning: ReasoningEffort,
  token: () => Promise<string>,
): ModelAdapter {
  // Capabilities come from CLI discovery, never from an unrelated API model ID.
  const model: Model<Api> = {
    id: metadata.id,
    name: metadata.name,
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: metadata.reasoningEfforts.some((level) => level !== "none"),
    input: metadata.images ? ["text", "image"] : ["text"],
    contextWindow: 0,
    maxTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  return new PiModelAdapter(
    {
      async *streamSimple(selected, context, options) {
        options.signal?.throwIfAborted();
        const apiKey = await token();
        options.signal?.throwIfAborted();
        const provider = await import(
          "@earendil-works/pi-ai/api/openai-codex-responses"
        );
        const { normalizeContext } = await import("@earendil-works/pi-ai");
        yield* provider.streamSimple(
          selected as Model<"openai-codex-responses">,
          normalizeContext(context),
          {
            ...options,
            apiKey,
            transport: "sse",
          },
        );
      },
    },
    model,
    reasoning,
  );
}
