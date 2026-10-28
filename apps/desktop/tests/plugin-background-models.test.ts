import { afterEach, expect, test } from "vitest";
import { createServer, type Server } from "node:http";
import { PluginBackgroundModels } from "../src/main/services/plugin-background-models";
import type { ModelProfileService } from "../src/main/services/model-profile-service";

const servers: Server[] = [];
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
