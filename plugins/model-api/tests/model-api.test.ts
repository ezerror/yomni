import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import type {
  PluginManifest,
  ServiceHandle,
  PluginContext,
} from "@yomni/contracts/plugin";
import type { ModelProfile } from "@yomni/contracts/model-profiles";
import type {
  ModelInferenceEvent,
  ModelInferenceRequest,
} from "@yomni/contracts/model-inference";
import { ModelRequestFailedError } from "@yomni/contracts/model-inference";
import { PluginRuntime, parsePluginPackage } from "@yomni/plugin-host";
import { __bindPluginModule } from "@yomni/plugin-sdk";
import modelsPackage from "../../models/package.json";
import modelsDeclaration from "../../models/yomni-manifest.json";
import { activate as models } from "../../models/src/index";
import pkg from "../package.json";
import declaration from "../yomni-manifest.json";
import { activate } from "../src/index";
import { modelInferenceAdapter } from "../../../packages/agent-host/src/model-inference-client";
import {
  ModelProfilesClient,
  type ModelProfilesClientPorts,
} from "../../../packages/plugin-sdk/src/model-profiles";
import { MODEL_ENDPOINT_CONTRACT } from "@yomni/contracts/model-endpoint";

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
  const root = await mkdtemp(join(tmpdir(), "yomni-model-api-"));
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
      permissions: ["yomni.storage.read", "yomni.storage.write"],
      provides: {
        "test.secure.storage": {
          contract: "yomni.platform.secure-storage",
          apiVersion: 1,
        },
      },
    },
    load: async () => ({
      activate: async () => ({
        services: {
          "test.secure.storage": {
            contract: "yomni.platform.secure-storage",
            apiVersion: 1,
            methods: {
              status: {
                requiredPermissions: ["yomni.storage.read"],
                call: async () => ({ available: true }),
              },
              encrypt: {
                requiredPermissions: ["yomni.storage.write"],
                call: async (raw) => ({
                  ciphertext: Buffer.from(
                    (raw as { value: string }).value,
                  ).toString("base64"),
                }),
              },
              decrypt: {
                requiredPermissions: ["yomni.storage.read"],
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
  let actor!: PluginContext;
  let selectService: ModelProfilesClientPorts["selectService"];
  runtime.add({
    manifest: {
      ...manifest("test.consumer"),
      permissions: [
        "yomni.models.read",
        "yomni.models.use",
        "yomni.models.write",
        "yomni.models.generate",
      ],
      consumes: {
        operations: {
          contract: "yomni.models.operations",
          apiVersion: 1,
          autoBind: true,
        },
        profiles: {
          contract: "yomni.models.profiles",
          apiVersion: 1,
          autoBind: true,
        },
        catalog: {
          contract: "yomni.models.catalog",
          apiVersion: 1,
          autoBind: true,
        },
        selection: {
          contract: "yomni.models.selection",
          apiVersion: 1,
          autoBind: true,
        },
        endpoints: {
          contract: "yomni.models.endpoints",
          apiVersion: 1,
          autoBind: true,
        },
        modelEndpoints: {
          ...MODEL_ENDPOINT_CONTRACT,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
        inference: {
          contract: "yomni.models.inference",
          apiVersion: 1,
          autoBind: true,
        },
      },
    },
    load: async () => ({
      activate: async (context) => {
        actor = context;
        handles = context.services!;
        selectService = context.selectService?.bind(context);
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
  const client = new ModelProfilesClient({
    profiles: handles.profiles!,
    operations: handles.operations!,
    catalog: handles.catalog!,
    selection: handles.selection!,
    endpoints: handles.endpoints!,
    ...(selectService ? { selectService } : {}),
  });
  return {
    runtime,
    enabled,
    api: handles.inference!,
    profile,
    input,
    client,
    actor,
  };
}

describe("standard API model provider", () => {
  it("selects the public usage service and renames without losing credentials or model settings", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            is_available: true,
            balance_infos: [
              {
                currency: "CNY",
                total_balance: "1.70",
                topped_up_balance: "1.70",
                granted_balance: "0.00",
              },
            ],
          }),
        ),
    );
    vi.stubGlobal("fetch", fetcher);
    const f = await fixture();
    expect(await f.client.accountUsage(f.profile)).toEqual({
      state: "unsupported",
    });
    expect(fetcher).not.toHaveBeenCalled();
    const official = await f.client.save({
      id: f.profile.id,
      name: f.profile.name,
      protocol: f.profile.protocol,
      models: f.profile.models,
      defaultModel: f.profile.defaultModel,
      modelBudgets: f.profile.modelBudgets!,
      headers: f.profile.headers!,
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "official-test-key",
    });
    const renamed = await f.client.rename(official.id, "DeepSeek Work");
    expect(renamed).toMatchObject({
      name: "DeepSeek Work",
      models: official.models,
      modelBudgets: official.modelBudgets,
      hasApiKey: true,
    });
    expect(await f.client.accountUsage(renamed)).toMatchObject({
      state: "ready",
      balances: [{ total: "1.70" }],
      dashboardUrl: "https://platform.deepseek.com/usage",
    });
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.deepseek.com/user/balance",
      expect.objectContaining({
        headers: { Authorization: "Bearer official-test-key" },
      }),
    );
  });

  it("rejects readonly and reduced-budget generation before any HTTP request", async () => {
    const f = await fixture();
    const fetcher = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetcher);
    for (const policy of [
      { readOnly: true },
      { permissionBudget: ["yomni.models.read"] },
    ]) {
      const events = await f.actor.withCallPolicy!(policy, () =>
        collect(f.api.stream("generate", f.input)),
      );
      expect(events).toEqual([expect.objectContaining({ type: "error" })]);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects readonly and reduced-budget endpoint probes before network effects", async () => {
    const f = await fixture();
    const fetcher = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetcher);
    const input = {
      protocol: "openai-chat" as const,
      baseUrl: "https://fixture.invalid/v1",
      seedModels: [],
      model: "fixture",
    };
    for (const policy of [
      { readOnly: true },
      { permissionBudget: ["yomni.models.read"] },
    ]) {
      await expect(
        f.actor.withCallPolicy!(policy, () => f.client.discover(input)),
      ).rejects.toMatchObject({ code: "PERMISSION" });
      await expect(
        f.actor.withCallPolicy!(policy, () => f.client.test(input)),
      ).rejects.toMatchObject({ code: "PERMISSION" });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("charges the original recovery budget once for a granted transient retry", async () => {
    const f = await fixture();
    const fetcher = vi.fn(async () =>
      fetcher.mock.calls.length === 1
        ? new Response("busy", { status: 503 })
        : response(),
    );
    vi.stubGlobal("fetch", fetcher);
    const tryConsume = vi.fn(() => true);
    const adapter = modelInferenceAdapter(f.api, {
      profileId: f.profile.id,
      model: "fixture",
      reasoningEffort: "none",
    });
    const events = await collect(
      adapter.stream({
        sessionId: "upstream",
        runId: "upstream",
        messages: [message],
        tools: [],
        signal: new AbortController().signal,
        recovery: { limit: 1, used: 0, tryConsume, resetAfterSuccess() {} },
      } as never),
    );
    expect(events.at(-1)).toMatchObject({ type: "completed" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(tryConsume).toHaveBeenCalledExactlyOnceWith("transport");
  });

  it("returning an inference stream cancels its real HTTP body reader", async () => {
    const f = await fixture();
    let stopped = false;
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init: RequestInit) => {
        signal = init.signal as AbortSignal;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n',
                ),
              );
            },
            cancel() {
              stopped = true;
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }),
    );
    const stream = f.api.stream("generate", f.input);
    expect((await stream.next()).value).toMatchObject({
      type: "text-delta",
      text: "partial",
    });
    await stream.return?.();
    expect(signal!.aborted).toBe(true);
    expect(stopped).toBe(true);
  });

  it("uses the public client and caller-authorized endpoint selection to test a disabled profile without exposing its key", async () => {
    const f = await fixture();
    await f.client.setEnabled(f.profile.id, false);
    const profile = await f.client.resolveProfile(f.profile.id);
    expect(profile.enabled).toBe(false);
    expect(profile).not.toHaveProperty("apiKey");
    const fetcher = vi.fn(async (_url, init: RequestInit) => {
      expect(new Headers(init.headers).get("authorization")).toBe(
        "Bearer test-secret",
      );
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "OK" } }] }),
        { headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetcher);
    expect(
      await f.client.test({
        profileId: profile.id,
        protocol: profile.protocol,
        baseUrl: profile.baseUrl,
        seedModels: [],
        model: "fixture",
      }),
    ).toMatchObject({ model: "fixture", elapsedMs: expect.any(Number) });
    expect(
      (await collect(f.api.stream("generate", f.input))).at(-1),
    ).toMatchObject({ type: "error" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("discovers purpose-filtered models, retains manual seeds and never reuses a saved key at a changed endpoint", async () => {
    const f = await fixture();
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://new.example/v1/models");
      expect(new Headers(init.headers).has("authorization")).toBe(false);
      return new Response(
        JSON.stringify({
          data: [
            { id: "chat-a", capabilities: { chat: true } },
            { id: "embed-a", capabilities: { embedding: true } },
            { id: "voice-a", type: "audio" },
          ],
        }),
      );
    });
    vi.stubGlobal("fetch", fetcher);
    expect(
      await f.client.discover({
        profileId: f.profile.id,
        protocol: "openai-chat",
        baseUrl: "https://new.example/v1",
        seedModels: ["manual-choice"],
      }),
    ).toEqual(["manual-choice", "chat-a"]);
    expect(
      await f.client.discover({
        profileId: f.profile.id,
        protocol: "openai-chat",
        baseUrl: "https://new.example/v1",
        purpose: "embedding",
        seedModels: ["manual-embedding"],
      }),
    ).toEqual(["manual-embedding", "embed-a"]);
  });

  it("reports multiple endpoint providers as ambiguous and selects only an explicit owner through selectService", async () => {
    const f = await fixture();
    const other = "test.other-api";
    f.enabled.add(other);
    f.runtime.add({
      manifest: {
        ...manifest(other),
        permissions: ["yomni.models.providers.publish", "yomni.models.write"],
        consumes: {
          registry: {
            contract: "yomni.models.providers",
            apiVersion: 1,
            autoBind: true,
          },
        },
        provides: {
          [`${other}.inference`]: {
            contract: "test.other.inference",
            apiVersion: 1,
          },
          [`${other}.endpoints`]: MODEL_ENDPOINT_CONTRACT,
        },
      },
      load: async () => ({
        activate: async (context) => {
          await context.services!.registry!.call("publish", {
            id: "api",
            kind: "api",
            protocols: ["openai-chat"],
            profiles: [],
            service: {
              id: `${other}.inference`,
              contract: "test.other.inference",
              apiVersion: 1,
            },
            endpoints: { id: `${other}.endpoints`, ...MODEL_ENDPOINT_CONTRACT },
          });
          return {
            services: {
              [`${other}.inference`]: {
                contract: "test.other.inference",
                apiVersion: 1,
                methods: { describe: { call: async () => ({}) } },
              },
              [`${other}.endpoints`]: {
                ...MODEL_ENDPOINT_CONTRACT,
                methods: {
                  discover: {
                    requiredPermissions: ["yomni.models.write"],
                    call: async () => ["other-model"],
                  },
                },
              },
            },
          };
        },
      }),
    });
    await f.runtime.reconcile(f.enabled);
    const input = {
      protocol: "openai-chat" as const,
      baseUrl: "https://example.com/v1",
      seedModels: [],
    };
    await expect(f.client.discover(input)).rejects.toThrow("ambiguous");
    expect(
      await f.client.discover({
        ...input,
        runtimeProvider: { owner: other, id: "api" },
      }),
    ).toEqual(["other-model"]);
    f.enabled.delete(other);
    await f.runtime.reconcile(f.enabled);
    await expect(
      f.client.discover({
        ...input,
        runtimeProvider: { owner: other, id: "api" },
      }),
    ).rejects.toThrow("unavailable");
  });

  it("cancels an endpoint HTTP request using the selected handle's caller scope", async () => {
    const f = await fixture();
    let requestSignal: AbortSignal | undefined;
    const started = Promise.withResolvers<void>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init: RequestInit) => {
        requestSignal = init.signal as AbortSignal;
        started.resolve();
        return new Promise<Response>((_resolve, reject) =>
          requestSignal!.addEventListener(
            "abort",
            () => reject(requestSignal!.reason),
            { once: true },
          ),
        );
      }),
    );
    const stop = new AbortController();
    const pending = f.client.discover(
      {
        protocol: "openai-chat",
        baseUrl: "https://example.com/v1",
        seedModels: [],
      },
      { signal: stop.signal },
    );
    const rejected = expect(pending).rejects.toThrow();
    await started.promise;
    stop.abort(new Error("Configuration cancelled"));
    await rejected;
    expect(requestSignal!.aborted).toBe(true);
  });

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

  it("continues a conversation with a named image in a saved tool result", async () => {
    const f = await fixture();
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(JSON.stringify(body.messages)).toContain(
        "data:image/jpeg;base64,aGVsbG8=",
      );
      expect(JSON.stringify(body.messages)).not.toContain("preview.jpg");
      return response();
    });
    vi.stubGlobal("fetch", fetcher);
    const events = await collect(
      f.api.stream("generate", {
        ...f.input,
        messages: [
          message,
          {
            ...message,
            id: "capture-call",
            role: "assistant",
            content: "",
            toolCalls: [{ id: "call_a", name: "capture", input: {} }],
          },
          {
            ...message,
            id: "capture-result",
            role: "tool",
            content: "Captured",
            toolCallId: "call_a",
            images: [
              {
                data: "aGVsbG8=",
                mimeType: "image/jpeg",
                filename: "preview.jpg",
              },
            ],
          },
          { ...message, id: "continue", content: "Continue with the preview" },
        ],
      }),
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toMatchObject({ type: "completed" });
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
