import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { HindsightEngine, EngineRuntime, bankId } from "../src/engine.ts";

test("revoking a public model worker lease stops its engine and releases the endpoint", async (t) => {
  const server = createServer((_req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ version: "1.1.0", features: {} }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const controller = new AbortController();
  let released = 0;
  const engine = new EngineRuntime("lease-test", () => {});
  t.after(async () => {
    await engine.stop();
    server.closeAllConnections();
    server.close();
  });
  await engine.start(
    { mode: "remote", url: `http://127.0.0.1:${server.address().port}` },
    undefined,
    {
      baseUrl: "http://127.0.0.1:1/v1",
      apiKey: "loopback-token",
      model: "fixture",
      signal: controller.signal,
      release: async () => {
        released++;
        controller.abort();
      },
    },
  );
  assert.ok(engine.engine);
  controller.abort(new Error("Provider stopped"));
  for (let i = 0; i < 30 && engine.engine; i++)
    await new Promise((resolve) => setTimeout(resolve, 1));
  assert.equal(engine.engine, undefined);
  assert.equal(released, 1);
});

test("official SDK sends scoped retain, operation, recall, source and delete requests", async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    requests.push({
      method: req.method,
      url: req.url,
      body: body ? JSON.parse(body) : null,
      auth: req.headers.authorization,
    });
    res.setHeader("Content-Type", "application/json");
    if (req.url.includes("/operations/"))
      res.end(JSON.stringify({ status: "completed", operation_id: "op" }));
    else if (req.url.endsWith("/memories/recall"))
      res.end(
        JSON.stringify({
          results: [{ id: "fact", text: "中文记忆", document_id: "doc" }],
        }),
      );
    else if (req.url.endsWith("/memories") && req.method === "POST")
      res.end(
        JSON.stringify({
          success: true,
          async: true,
          operation_id: "op",
          items_count: 1,
          bank_id: bankId("one"),
        }),
      );
    else if (req.url.includes("/documents/doc") && req.method === "GET")
      res.end(JSON.stringify({ original_text: "用户原文" }));
    else res.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const engine = new HindsightEngine(
    `http://127.0.0.1:${server.address().port}`,
    "test-token",
  );
  const signal = new AbortController().signal;
  const source = {
    id: "doc",
    project: "one",
    session: "s1",
    text: "中文记忆",
    label: "来源",
    timestamp: new Date().toISOString(),
    operation: randomUUID(),
    truncated: false,
  };
  assert.equal(await engine.retain(source, signal), "op");
  assert.equal(await engine.operation("one", "op", signal), "completed");
  assert.equal(
    (await engine.recall("one", "偏好", signal))[0].text,
    "中文记忆",
  );
  assert.equal(await engine.document("one", "doc", signal), "用户原文");
  await engine.remove("one", "doc", signal);
  const retain = requests.find(
    (req) => req.url.endsWith("/memories") && req.method === "POST",
  );
  assert.equal(retain.body.operation_id, source.operation);
  assert.equal(retain.body.items[0].document_id, "doc");
  assert.equal(retain.body.items[0].metadata.source, "yomni-user-messages");
  assert.match(bankId("one"), /^yomni-[a-f0-9]{32}$/);
  assert.ok(
    requests.every(
      (req) =>
        req.url.includes(bankId("one")) && req.auth === "Bearer test-token",
    ),
  );
});
test("deleting an already missing Hindsight document is idempotent", async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ detail: "Document not found" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const engine = new HindsightEngine(
    `http://127.0.0.1:${server.address().port}`,
  );
  await engine.remove("one", "missing", new AbortController().signal);
});
