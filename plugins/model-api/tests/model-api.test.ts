import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import type { PluginManifest, ServiceHandle } from "@anypal/contracts/plugin";
import type { ModelProfile } from "@anypal/contracts/model-profiles";
import type {
  ModelInferenceEvent,
  ModelInferenceRequest,
} from "@anypal/contracts/model-inference";
import { ModelRequestFailedError } from "@anypal/contracts/model-inference";
import { PluginRuntime, parsePluginPackage } from "@anypal/plugin-host";
import { __bindPluginModule } from "@anypal/plugin-sdk";
import modelsPackage from "../../models/package.json";
import modelsDeclaration from "../../models/pal-manifest.json";
import { activate as models } from "../../models/src/index";
import pkg from "../package.json";
import declaration from "../pal-manifest.json";
import { activate } from "../src/index";
import { modelInferenceAdapter } from "../../../packages/agent-host/src/model-inference-client";

const owner = parsePluginPackage(modelsPackage, modelsDeclaration).manifest;
const provider = parsePluginPackage(pkg, declaration).manifest;
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.unstubAllGlobals();
});
const manifest = (id: string): PluginManifest => ({
  apiVersion: 1,
  id,
  name: id,
  version: "1.0.0",
  main: "test.js",
  declarations: {},
  permissions: [],
});
const message = {
  id: "input",
  createdAt: "2026-11-01T00:00:00Z",
  role: "user" as const,
  content: "Hello",
};
const done =
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
const sse = (...chunks: unknown[]) =>
  chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") +
  "data: [DONE]\n\n";
const response = (body = done) =>
  new Response(body, { headers: { "content-type": "text/event-stream" } });
async function collect(
  stream: AsyncIterable<unknown>,
): Promise<ModelInferenceEvent[]> {
  const output: ModelInferenceEvent[] = [];
  for await (const event of stream) output.push(event as ModelInferenceEvent);
  return output;
}

async function fixture(protocol = "openai-chat", explicit = true) {
  const root = await mkdtemp(join(tmpdir(), "pal-model-api-"));
  const enabled = new Set([
    owner.id,
    provider.id,
    "test.secure",
    "test.consumer",
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  cleanup.push(async () => {
    await runtime.close();
    const checked = relative(tmpdir(), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe test cleanup");
    await rm(root, { recursive: true, force: true });
  });
  runtime.add({
    manifest: {
      ...manifest("test.secure"),
      permissions: ["pal.storage.read", "pal.storage.write"],
      provides: {
        "test.secure.storage": {
          contract: "pal.platform.secure-storage",
          apiVersion: 1,
        },
      },
    },
    load: async () => ({
      activate: async () => ({
        services: {
          "test.secure.storage": {
            contract: "pal.platform.secure-storage",
            apiVersion: 1,
            methods: {
              status: {
                requiredPermissions: ["pal.storage.read"],
                call: async () => ({ available: true }),
              },
              encrypt: {
                requiredPermissions: ["pal.storage.write"],
                call: async (raw) => ({
                  ciphertext: Buffer.from(
                    (raw as { value: string }).value,
                  ).toString("base64"),
                }),
              },
              decrypt: {
                requiredPermissions: ["pal.storage.read"],
                call: async (raw) => ({
                  value: Buffer.from(
                    (raw as { ciphertext: string }).ciphertext,
                    "base64",
                  ).toString(),
                }),
              },
            },
          },
        },
      }),
    }),
  });
  runtime.add({ manifest: owner, load: async () => ({ activate: models }) });
  runtime.add({
    manifest: provider,
    load: async () => __bindPluginModule({ activate }),
  });
  let handles: Readonly<Record<string, ServiceHandle>> = {};
  runtime.add({
    manifest: {
      ...manifest("test.consumer"),
      permissions: [
        "pal.models.write",
        "pal.model-api.use",
        "pal.network.fetch",
      ],
      consumes: {
        operations: {
          contract: "pal.models.operations",
          apiVersion: 1,
          autoBind: true,
        },
        inference: {
          contract: "pal.models.inference",
          apiVersion: 1,
          autoBind: true,
        },
      },
    },
    load: async () => ({
      activate: async (context) => {
        handles = context.services!;
      },
    }),
  });
  await runtime.reconcile(enabled);
  expect(
    runtime
      .list()
      .filter((item) => enabled.has(item.manifest.id))
      .map((item) => [item.manifest.id, item.state]),
  ).toEqual(
    expect.arrayContaining([
      [provider.id, "active"],
      ["test.consumer", "active"],
    ]),
  );
  const profile = (await handles.operations!.call("save", {
    name: "API profile",
    protocol,
    baseUrl: "https://relay.example/custom/chat/completions",
    apiKey: "test-secret",
    defaultModel: "fixture",
    models: ["fixture"],
    providerId: "fixture-provider",
    ...(explicit ? { runtimeProvider: { owner: provider.id, id: "api" } } : {}),
    headers: { "X-Affinity": "{{requestId}}" },
    modelBudgets: { fixture: { maxOutputTokens: 64 } },
  })) as ModelProfile;
  const input: ModelInferenceRequest = {
    profileId: profile.id,
    model: "fixture",
    reasoningEffort: "none",
    requestId: "opaque-request",
    messages: [message],
    tools: [],
  };
  return { runtime, enabled, api: handles.inference!, profile, input };
}

describe("standard API model provider", () => {
  it("constructs its transport and streams tool arguments, images, endpoint/header overrides and complete usage", async () => {
    const f = await fixture();
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://relay.example/custom/chat/completions");
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe("Bearer test-secret");
      expect(headers.get("x-affinity")).toBe("opaque-request");
      const body = JSON.parse(String(init.body));
      expect(body.max_tokens ?? body.max_completion_tokens).toBe(32);
      expect(body.model).toBe("fixture");
      expect(body.temperature).toBe(0.2);
      expect(body.messages[0].content).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "image_url",
            image_url: expect.objectContaining({
              url: "data:image/png;base64,aGVsbG8=",
            }),
          }),
        ]),
      );
      return response(
        sse(
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_a",
                      function: { name: "search", arguments: '{"query":' },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, function: { arguments: '"hello"}' } },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          },
          {
            choices: [],
            usage: {
              prompt_tokens: 10,
              completion_tokens: 8,
              prompt_tokens_details: { cached_tokens: 4 },
              completion_tokens_details: { reasoning_tokens: 3 },
            },
          },
        ),
      );
    });
    vi.stubGlobal("fetch", fetcher);
    const events = await collect(
      f.api.stream("generate", {
        ...f.input,
        messages: [
          { ...message, images: [{ data: "aGVsbG8=", mimeType: "image/png" }] },
        ],
        tools: [
          {
            id: "search",
            description: "Search",
            inputSchema: {
              type: "object",
              properties: { query: { type: "string" } },
            },
          },
        ],
        maxOutputTokens: 32,
        extraBody: {
          temperature: 0.2,
          model: "must-not-replace",
          messages: [],
        },
      }),
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(
      events.filter((event) => event.type === "tool-input-delta"),
    ).not.toHaveLength(0);
    expect(events).toContainEqual({
      type: "tool-call",
      id: "call_a",
      name: "search",
      input: { query: "hello" },
    });
    expect(events.at(-1)).toMatchObject({
      type: "completed",
      usage: {
        inputTokens: 10,
        outputTokens: 8,
        cacheReadTokens: 4,
        reasoningTokens: 3,
      },
    });
    expect(
      events.findIndex((event) => event.type === "model-blocks"),
    ).toBeLessThan(events.findIndex((event) => event.type === "tool-call"));
  });

  it("supports the real Anthropic serializer and cache usage without application fields", async () => {
    const f = await fixture("anthropic-messages");
    const wire = [
      {
        type: "message_start",
        message: {
          id: "a",
          type: "message",
          role: "assistant",
          model: "fixture",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: 5,
            output_tokens: 0,
            cache_read_input_tokens: 3,
            cache_creation_input_tokens: 2,
          },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "OK" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 2 },
      },
      { type: "message_stop" },
    ]
      .map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join("");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init: RequestInit) => {
        expect(new Headers(init.headers).get("x-api-key")).toBe("test-secret");
        expect(JSON.parse(String(init.body)).thinking).toBeUndefined();
        return response(wire);
      }),
    );
    const events = await collect(f.api.stream("generate", f.input));
    expect(events).toContainEqual({ type: "text-delta", text: "OK" });
    expect(events.at(-1)).toMatchObject({
      type: "completed",
      usage: {
        inputTokens: 10,
        outputTokens: 2,
        cacheReadTokens: 3,
        cacheWriteTokens: 2,
      },
    });
  });

  it("exposes a retry checkpoint without prefetching and return denies the next network request", async () => {
    const f = await fixture();
    const fetcher = vi.fn(async () => new Response("busy", { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const stream = f.api.stream("generate", f.input);
    expect((await stream.next()).value).toMatchObject({
      type: "transport-retry",
      attempt: 1,
      reason: "http-status",
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(fetcher).toHaveBeenCalledTimes(1);
    await stream.return?.();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("consumes the original Agent recovery budget only at an actual retry and denies exhausted budgets before a request", async () => {
    const f = await fixture();
    const fetcher = vi.fn(async () => new Response("busy", { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const tryConsume = vi.fn(() => false);
    const adapter = modelInferenceAdapter(f.api, {
      profileId: f.profile.id,
      model: "fixture",
      reasoningEffort: "none",
    });
    const request = {
      sessionId: "not-on-wire",
      runId: "not-on-wire",
      messages: [message],
      tools: [],
      signal: new AbortController().signal,
      recovery: { limit: 0, used: 0, tryConsume, resetAfterSuccess() {} },
    };
    await expect(
      collect(adapter.stream(request as never)),
    ).rejects.toBeInstanceOf(ModelRequestFailedError);
    expect(tryConsume).toHaveBeenCalledExactlyOnceWith("transport");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("grants a bounded retry through the next pull and negotiates output parameters through the same checkpoint", async () => {
    const f = await fixture();
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        bodies.push(body);
        if (bodies.length === 1)
          return new Response(
            JSON.stringify({
              error: {
                code: "unsupported_parameter",
                param: "max_tokens",
                message: "Use max_completion_tokens instead",
              },
            }),
            { status: 400 },
          );
        return response();
      }),
    );
    const events = await collect(f.api.stream("generate", f.input));
    expect(events[0]).toMatchObject({
      type: "transport-retry",
      reason: "token-parameter",
    });
    expect(events.at(-1)).toMatchObject({ type: "completed" });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.max_completion_tokens).toBe(64);
    expect(bodies[1]).not.toHaveProperty("max_tokens");
  });

  it.each(["caller", "provider"])(
    "%s disable terminates a paused retry and old-generation handles never resume it",
    async (side) => {
      const f = await fixture();
      const fetcher = vi.fn(async () => new Response("busy", { status: 503 }));
      vi.stubGlobal("fetch", fetcher);
      const stream = f.api.stream("generate", {
        ...f.input,
        requestId: `generation-${side}`,
      });
      expect((await stream.next()).value).toMatchObject({
        type: "transport-retry",
      });
      f.enabled.delete(side === "caller" ? "test.consumer" : provider.id);
      await f.runtime.reconcile(f.enabled);
      await expect(stream.next()).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(1);
      await stream.return?.();
    },
  );

  it("reports rejection/context/output errors as terminal facts and never commits truncated tool calls", async () => {
    const f = await fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 401 })),
    );
    expect(
      (await collect(f.api.stream("generate", f.input))).at(-1),
    ).toMatchObject({
      type: "error",
      error: { kind: "request", acceptance: "rejected" },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response("maximum context length", { status: 400 }),
      ),
    );
    expect(
      (await collect(f.api.stream("generate", f.input))).at(-1),
    ).toMatchObject({
      type: "error",
      error: { kind: "limit", limit: "context" },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response(
          sse({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "partial",
                      function: { name: "search", arguments: '{"q":' },
                    },
                  ],
                },
                finish_reason: "length",
              },
            ],
          }),
        ),
      ),
    );
    const events = await collect(f.api.stream("generate", f.input));
    expect(events.at(-1)).toMatchObject({
      type: "error",
      error: { kind: "limit", limit: "output", canContinueText: false },
    });
    expect(events.some((event) => event.type === "tool-call")).toBe(false);
  });

  it("accepts the model owner's unique resolved reference without a saved binding and rejects business fields", async () => {
    const f = await fixture("openai-chat", false);
    const fetcher = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetcher);
    expect(
      (await collect(f.api.stream("generate", f.input))).at(-1),
    ).toMatchObject({
      type: "completed",
    });
    expect(
      (
        await collect(
          f.api.stream("generate", { ...f.input, sessionId: "forbidden" }),
        )
      ).at(-1),
    ).toMatchObject({ type: "error", error: { kind: "invalid" } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
