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
