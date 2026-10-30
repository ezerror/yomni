import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchChatCompletion } from "../src/main/model/chat-completion-request";

afterEach(() => vi.unstubAllGlobals());
const rejection = (
  parameter = "max_tokens",
  replacement = "max_completion_tokens",
) =>
  new Response(
    JSON.stringify({
      error: {
        code: "unsupported_parameter",
        param: parameter,
        message: `Unsupported parameter: '${parameter}'. Use '${replacement}' instead.`,
      },
    }),
    { status: 400 },
  );

describe("chat completion token compatibility", () => {
  it("retries a rejected token parameter once and remembers it for the same endpoint/model", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      return body.max_tokens ? rejection() : new Response("data: [DONE]\n\n");
    });
    const body = {
      model: "compat-model",
      messages: [{ role: "user", content: "Evidence" }],
      stream: true,
    };
    const signal = new AbortController().signal;
    expect(
      (
        await fetchChatCompletion(
          "https://compat.test/v1/chat/completions",
          { signal },
          body,
          2048,
        )
      ).ok,
    ).toBe(true);
    expect(bodies).toEqual([
      { ...body, max_tokens: 2048 },
      { ...body, max_completion_tokens: 2048 },
    ]);
    expect(body).not.toHaveProperty("max_tokens");
    await fetchChatCompletion(
      "https://compat.test/v1/chat/completions",
      { signal },
      body,
      512,
    );
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toMatchObject({ max_completion_tokens: 512 });
  });
  it.each([400, 401, 403, 404])(
    "does not replay unrelated HTTP %s failures",
    async (status) => {
      const fetch = vi.fn(
        async () =>
          new Response('{"error":{"code":"invalid_model","param":"model"}}', {
            status,
          }),
      );
      vi.stubGlobal("fetch", fetch);
      const response = await fetchChatCompletion(
        `https://rejected-${status}.test/v1/chat/completions`,
        {},
        { model: "model" },
        2048,
      );
      expect(response.status).toBe(status);
      expect((await response.json()).error.code).toBe("invalid_model");
      expect(fetch).toHaveBeenCalledOnce();
    },
  );
  it("keeps legacy providers on max_tokens and never retries an accepted stream", async () => {
    const fetch = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response("data: [DONE]\n\n"),
    );
    vi.stubGlobal("fetch", fetch);
    await fetchChatCompletion(
      "https://legacy.test/v1/chat/completions",
      {},
      { model: "legacy" },
      2048,
    );
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      max_tokens: 2048,
    });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("honors the host recovery budget before a compatibility retry", async () => {
    const fetch = vi.fn(async () => rejection());
    vi.stubGlobal("fetch", fetch);
    const recovery = { tryConsume: vi.fn(() => false) };
    const response = await fetchChatCompletion(
      "https://budget.test/v1/chat/completions",
      {},
      { model: "model" },
      2048,
      recovery as never,
    );
    expect(response.status).toBe(400);
    expect(fetch).toHaveBeenCalledOnce();
    expect(recovery.tryConsume).toHaveBeenCalledWith("transport");
  });
});
