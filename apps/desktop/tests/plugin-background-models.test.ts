import { afterEach, expect, test, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { PluginBackgroundModels } from "../src/main/services/plugin-background-models";
import type { ModelProfileService } from "../src/main/services/model-profile-service";
import type { ModelAdapter } from "@anypal/contracts";
import { createModelAdapter } from "../src/main/model/create-model-adapter";
import { PiModelAdapter } from "../src/main/model/pi-model-adapter";

const servers: Server[] = [];

const textProfile = {
  id: "text-profile",
  name: "Text provider",
  enabled: true,
  protocol: "openai-chat" as const,
  baseUrl: "https://private-endpoint.invalid/v1",
  apiKey: "private-key",
  defaultModel: "text-model",
  models: ["text-model"],
  modelConfigurations: {
    "text-model": {
      alias: "Readable model",
      reasoningEfforts: ["none", "high"] as const,
      defaultReasoningEffort: "high" as const,
    },
  },
};
afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});

test("text metadata includes API and account models without changing lease choices or exposing credentials", async () => {
  const profiles = [
    textProfile,
    {
      ...textProfile,
      id: "account",
      connection: { kind: "account", accountId: "private-account" },
    },
    { ...textProfile, id: "anthropic", protocol: "anthropic-messages" },
    { ...textProfile, id: "disabled", enabled: false },
    { ...textProfile, id: "embedding", purpose: "embedding" },
    { ...textProfile, id: "external", connection: { kind: "agent" } },
  ];
  const models = new PluginBackgroundModels({
    list: async () => profiles,
  } as unknown as ModelProfileService);
  const metadata = await models.listTextModels();
  expect(metadata).toEqual([
    expect.objectContaining({
      id: "text-profile/text-model",
      label: "Readable model",
      reasoningEfforts: ["none", "high"],
      defaultReasoningEffort: "high",
      supportsExtraBody: true,
    }),
    expect.objectContaining({
      id: "account/text-model",
      supportsExtraBody: false,
    }),
    expect.objectContaining({
      id: "anthropic/text-model",
      supportsExtraBody: false,
    }),
  ]);
  expect(JSON.stringify(metadata)).not.toMatch(
    /private-key|private-endpoint|private-account/,
  );
  expect((await models.list()).map((model) => model.id)).toEqual([
    "text-profile/text-model",
  ]);
});

test("tool-free text inference uses the host adapter with its output budget, reasoning, JSON instruction and usage", async () => {
  const stream = vi.fn(async function* (
    _request: Parameters<ModelAdapter["stream"]>[0],
  ) {
    yield { type: "text-delta" as const, text: '{"ok":' };
    yield { type: "text-delta" as const, text: "true}" };
    yield {
      type: "completed" as const,
      usage: { inputTokens: 11, outputTokens: 4 },
    };
  });
  const createAdapter = vi.fn(() => ({ stream }));
  const account = {
    ...textProfile,
    connection: { kind: "account", accountId: "saved-account" },
  };
  const models = new PluginBackgroundModels({
    list: async () => [account],
    resolve: async () => account,
    createAdapter,
  } as unknown as ModelProfileService);
  const result = await models.complete(
    {
      modelId: "text-profile/text-model",
      prompt: "Synthetic preference",
      system: "Use evidence",
      responseFormat: "json",
      maxOutputTokens: 64,
      reasoningEffort: "none",
    },
    new AbortController().signal,
  );
  expect(result).toEqual({
    text: '{"ok":true}',
    usage: { inputTokens: 11, outputTokens: 4 },
  });
  expect(createAdapter).toHaveBeenCalledWith(
    expect.objectContaining({
      modelBudgets: { "text-model": { maxOutputTokens: 64 } },
    }),
    expect.objectContaining({
      selection: {
        profileId: "text-profile",
        model: "text-model",
        reasoningEffort: "none",
      },
    }),
  );
  expect(stream.mock.calls[0]?.[0]).toMatchObject({
    tools: [],
    maxOutputTokens: 64,
    messages: [
      { role: "system", content: expect.stringContaining("valid JSON") },
      { role: "user", content: "Synthetic preference" },
    ],
  });
});

test("text inference rejects stale models, unsupported options and tool injection instead of falling back", async () => {
  const createAdapter = vi.fn(() => ({ stream: async function* () {} }));
  const account = {
    ...textProfile,
    connection: { kind: "account", accountId: "saved-account" },
  };
  const models = new PluginBackgroundModels({
    list: async () => [account],
    resolve: async () => account,
    createAdapter,
  } as unknown as ModelProfileService);
  const base = { modelId: "text-profile/text-model", prompt: "Synthetic" };
  const signal = new AbortController().signal;
  await expect(
    models.complete({ ...base, modelId: "missing/model" }, signal),
  ).rejects.toThrow("enabled background");
  await expect(
    models.complete({ ...base, reasoningEffort: "medium" }, signal),
  ).rejects.toThrow("reasoning level");
  await expect(
    models.complete({ ...base, extraBody: { temperature: 0 } }, signal),
  ).rejects.toThrow("API model");
  await expect(
    models.complete({ ...base, extraBody: { tools: [] } }, signal),
  ).rejects.toThrow("request fields");
  await expect(
    models.complete({ ...base, maxOutputTokens: 0 }, signal),
  ).rejects.toThrow("request settings");
  expect(createAdapter).not.toHaveBeenCalled();
  await expect(models.complete(base, signal)).rejects.toThrow(
    "returned no text",
  );
});

test("text inference retains the shared OpenAI output parameter negotiation for custom API requests", async () => {
  const requests: Record<string, unknown>[] = [];
  const upstream = createServer(async (request, response) => {
    let content = "";
    for await (const part of request) content += part;
    const body = JSON.parse(content);
    requests.push(body);
    expect(body.temperature).toBe(0);
    expect(body.model).toBe("text-model");
    expect(body.tools).toBeUndefined();
    if (body.max_tokens) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          error: {
            code: "unsupported_parameter",
            param: "max_tokens",
            message:
              "Unsupported max_tokens. Use max_completion_tokens instead.",
          },
        }),
      );
      return;
    }
    expect(body.max_completion_tokens).toBe(64);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      'data: {"choices":[{"delta":{"content":"complete"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    );
  });
  servers.push(upstream);
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  const address = upstream.address();
  if (!address || typeof address === "string")
    throw new Error("No fixture port");
  const profile = {
    ...textProfile,
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    hasApiKey: true,
    updatedAt: new Date(0).toISOString(),
    headers: {},
  };
  const models = new PluginBackgroundModels({
    list: async () => [profile],
    resolve: async () => profile,
    createAdapter: createModelAdapter,
  } as unknown as ModelProfileService);
  expect(
    await models.complete(
      {
        modelId: "text-profile/text-model",
        prompt: "Synthetic",
        maxOutputTokens: 64,
        reasoningEffort: "none",
        extraBody: { temperature: 0 },
      },
      new AbortController().signal,
    ),
  ).toEqual({
    text: "complete",
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
  });
  expect(requests).toHaveLength(2);
});

test("text inference rejects late output after caller cancellation and observes request timeout", async () => {
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const stream = async function* (
    request: Parameters<ModelAdapter["stream"]>[0],
  ) {
    started();
    await new Promise<void>((resolve) => {
      if (request.signal.aborted) resolve();
      else
        request.signal.addEventListener("abort", () => resolve(), {
          once: true,
        });
    });
    yield { type: "text-delta" as const, text: "late output" };
  };
  const models = new PluginBackgroundModels({
    list: async () => [textProfile],
    resolve: async () => textProfile,
    createAdapter: () => ({ stream }),
  } as unknown as ModelProfileService);
  const controller = new AbortController();
  const result = models.complete(
    { modelId: "text-profile/text-model", prompt: "Synthetic" },
    controller.signal,
  );
  await ready;
  controller.abort(new Error("Activation stopped"));
  await expect(result).rejects.toThrow("Activation stopped");
  await expect(
    models.complete(
      { modelId: "text-profile/text-model", prompt: "Synthetic", timeoutMs: 1 },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ name: "TimeoutError" });
});

test("account text transport forwards an explicit per-call output budget to its existing SDK", async () => {
  const streamSimple = vi.fn(() => ({
    async *[Symbol.asyncIterator]() {
      yield { type: "text_delta", delta: "account output" };
      yield {
        type: "done",
        reason: "stop",
        message: {
          usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
        },
      };
    },
  }));
  const adapter = new PiModelAdapter(
    { streamSimple } as never,
    {} as never,
    "high",
  );
  const events = [];
  for await (const event of adapter.stream({
    sessionId: "background" as never,
    runId: "run" as never,
    tools: [],
    messages: [],
    signal: new AbortController().signal,
    maxOutputTokens: 41,
  }))
    events.push(event);
  expect(streamSimple).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.objectContaining({ maxTokens: 41, reasoning: "high" }),
  );
  expect(events).toEqual([
    { type: "text-delta", text: "account output" },
    {
      type: "completed",
      usage: {
        inputTokens: 1,
        outputTokens: 2,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    },
  ]);
});

test("background lease forwards the selected model without exposing the stored provider key", async () => {
  const upstream = createServer(async (request, response) => {
    expect(request.headers.authorization).toBe("Bearer stored-secret");
    expect(request.url).toBe("/v1/chat/completions");
    let body = "";
    for await (const chunk of request) body += chunk.toString();
    expect(JSON.parse(body).model).toBe("chosen-model");
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
  });
  servers.push(upstream);
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  const profile = {
    id: "profile",
    name: "Local API",
    enabled: true,
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    models: ["chosen-model"],
    apiKey: "stored-secret",
    headers: {},
  };
  const models = new PluginBackgroundModels({
    list: async () => [
      profile,
      { ...profile, id: "agent", connection: { kind: "agent" } },
    ],
    resolve: async () => profile,
  } as unknown as ModelProfileService);
  expect((await models.list()).map((item) => item.id)).toEqual([
    "profile/chosen-model",
  ]);
  const controller = new AbortController();
  const lease = await models.lease("profile/chosen-model", controller.signal);
  expect(lease.apiKey).not.toBe("stored-secret");
  const denied = await fetch(`${lease.baseUrl}/chat/completions`, {
    method: "POST",
  });
  expect(denied.status).toBe(401);
  const response = await fetch(`${lease.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${lease.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "wrong-model",
      messages: [{ role: "user", content: "hello" }],
    }),
  });
  expect(response.status).toBe(200);
  expect((await response.json()).choices[0].message.content).toBe("ok");
  await lease.release();
});

test("embeddings use explicitly enabled models and preserve input ordering", async () => {
  const upstream = createServer(async (request, response) => {
    expect(request.url).toBe("/v1/embeddings");
    expect(request.headers.authorization).toBe("Bearer secret");
    let body = "";
    for await (const chunk of request) body += chunk.toString();
    expect(JSON.parse(body)).toEqual({
      model: "vector",
      input: ["first", "second"],
    });
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        data: [
          { index: 1, embedding: [0, 1] },
          { index: 0, embedding: [1, 0] },
        ],
      }),
    );
  });
  servers.push(upstream);
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  const profile = {
    id: "profile",
    name: "API",
    enabled: true,
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    purpose: "embedding",
    models: ["vector"],
    apiKey: "secret",
  };
  const models = new PluginBackgroundModels({
    list: async () => [
      profile,
      { ...profile, id: "chat", purpose: "chat", models: ["chat"] },
    ],
    resolve: async () => profile,
  } as unknown as ModelProfileService);
  expect((await models.listEmbeddings()).map((item) => item.id)).toEqual([
    "profile/vector",
  ]);
  expect((await models.list()).map((item) => item.id)).toEqual(["chat/chat"]);
  expect(
    await models.embed(
      "profile/vector",
      ["first", "second"],
      new AbortController().signal,
    ),
  ).toEqual([
    [1, 0],
    [0, 1],
  ]);
  await expect(
    models.embed("profile/chat", ["first"], new AbortController().signal),
  ).rejects.toThrow();
});

test("local ONNX embeddings use the same plugin API without entering chat model lists", async () => {
  const local = {
    list: async () => [
      {
        id: "BAAI/bge-small-zh-v1.5",
        label: "BGE",
        installed: true,
        enabled: true,
        installing: false,
        size: "90 MB",
      },
    ],
    embed: async (model: string, texts: readonly string[]) => {
      expect(model).toBe("BAAI/bge-small-zh-v1.5");
      return texts.map(() => [0.5, 0.5]);
    },
  };
  const models = new PluginBackgroundModels({
    list: async () => [],
    localEmbeddings: local,
  } as unknown as ModelProfileService);
  const entries = await models.listEmbeddings();
  expect(entries.map((item) => item.id)).toEqual([
    "onnx/BAAI/bge-small-zh-v1.5",
  ]);
  expect(await models.list()).toEqual([]);
  expect(
    await models.embed(entries[0]!.id, ["中文"], new AbortController().signal),
  ).toEqual([[0.5, 0.5]]);
});
