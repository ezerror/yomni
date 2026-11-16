import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { workspacePage } from "./account-pages.mjs";
import { enableDefaultAgent } from "./agent-runtime.mjs";

const artifacts = resolve(
  "artifacts/desktop",
  `pi-model-transports-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const requests = [];
const errors = [];
const server = createServer(async (request, response) => {
  try {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const anthropic = request.url === "/anthropic/proxy/messages";
    assert(anthropic || request.url === "/api/v1/chat/completions");
    assert.equal(
      request.headers[anthropic ? "x-api-key" : "authorization"],
      anthropic ? "fixture-key" : "Bearer fixture-key",
    );
    assert.equal(request.headers["x-yomni-test"], "pi-unification");
    assert.equal(body.max_tokens, 128);
    assert.equal(body.model, "fixture");
    if (anthropic && requests.some((entry) => entry.path === request.url)) {
      assert(
        JSON.stringify(body.messages).includes("fixture-signature"),
        "Earlier signed thinking is replayed",
      );
    }
    if (!anthropic)
      assert(
        !JSON.stringify(body.messages).includes("fixture-signature"),
        "Foreign signatures stay out of OpenAI requests",
      );
    requests.push({ path: request.url, body });
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const answer = anthropic ? "PI_ANTHROPIC_OK" : "PI_OPENAI_OK";
    if (anthropic) {
      for (const event of [
        {
          type: "message_start",
          message: {
            id: "message",
            type: "message",
            role: "assistant",
            model: "fixture",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: {
              input_tokens: 8,
              output_tokens: 0,
              cache_read_input_tokens: 3,
            },
          },
        },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "thinking", thinking: "", signature: "" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "thinking_delta", thinking: "hidden-thought" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "signature_delta", signature: "fixture-signature" },
        },
        { type: "content_block_stop", index: 0 },
        {
          type: "content_block_start",
          index: 1,
          content_block: { type: "text", text: "" },
        },
        {
          type: "content_block_delta",
          index: 1,
          delta: { type: "text_delta", text: answer },
        },
        { type: "content_block_stop", index: 1 },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 2 },
        },
        { type: "message_stop" },
      ])
        response.write(
          `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
        );
      response.end();
    } else {
      response.end(
        `data: ${JSON.stringify({ choices: [{ delta: { content: answer }, finish_reason: "stop" }], usage: { prompt_tokens: 11, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 3 } } })}\n\ndata: [DONE]\n\n`,
      );
    }
  } catch (error) {
    errors.push(String(error));
    if (!response.headersSent) response.writeHead(400);
    response.end(String(error));
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let app;
let page;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_DATA_DIR: data,
      YOMNI_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const account = await app.firstWindow();
  await account.waitForFunction(() => !!window.yomni?.userAccounts);
  await account.evaluate(() =>
    window.yomni.userAccounts.setup({
      username: "pi-transport-test",
      displayName: "Acceptance",
      password: "isolated-test-password-123",
    }),
  );
  page = await workspacePage(app);
  page.on("pageerror", (error) => errors.push(error.message));
  await enableDefaultAgent(app, page);
  const base = `http://127.0.0.1:${server.address().port}`;
  const result = await page.evaluate(async (base) => {
    const conversation = await window.yomni.conversations.create("default");
    if (!conversation.ok) throw new Error(conversation.error.message);
    const profiles = [];
    for (const protocol of ["openai-chat", "anthropic-messages"])
      profiles.push(
        await window.yomni.models.saveProfile({
          name: `Pi ${protocol}`,
          protocol,
          baseUrl:
            protocol === "openai-chat"
              ? `${base}/api/v1`
              : `${base}/anthropic/proxy/messages`,
          apiKey: "fixture-key",
          headers: { "X-Yomni-Test": "pi-unification" },
          defaultModel: "fixture",
          models: ["fixture"],
          enabled: true,
          modelBudgets: { fixture: { maxOutputTokens: 128 } },
        }),
      );
    const turns = [];
    for (const profile of [
      profiles[0],
      profiles[1],
      profiles[0],
      profiles[1],
    ]) {
      const completed = await new Promise(async (resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error("Local fixture run timed out"));
        }, 30000);
        const off = window.yomni.runs.onEvent((event) => {
          if (event.sessionId !== conversation.value.id) return;
          if (event.type === "run.failed" || event.type === "run.completed") {
            clearTimeout(timer);
            off();
            if (event.type === "run.failed") reject(new Error(event.message));
            else resolve(event.message);
          }
        });
        try {
          const start = await window.yomni.runs.start({
            sessionId: conversation.value.id,
            projectId: "default",
            content: "Reply from the local fixture.",
            selection: {
              profileId: profile.id,
              model: "fixture",
              reasoningEffort: "none",
            },
          });
          if (!start.ok) {
            clearTimeout(timer);
            off();
            reject(new Error(start.error.message));
          }
        } catch (error) {
          clearTimeout(timer);
          off();
          reject(error);
        }
      });
      turns.push(completed);
    }
    const saved = await window.yomni.conversations.get(conversation.value.id);
    if (!saved.ok) throw new Error(saved.error.message);
    return { turns, saved: saved.value, anthropicProfile: profiles[1].id };
  }, base);
  assert.deepEqual(
    result.turns.map((turn) => turn.content),
    ["PI_OPENAI_OK", "PI_ANTHROPIC_OK", "PI_OPENAI_OK", "PI_ANTHROPIC_OK"],
  );
  for (const turn of result.turns)
    assert.equal(turn.modelBlocks?.[0]?.type, "yomni.pi-message");
  assert.equal(requests.length, 4);
  assert.equal(
    result.saved.messages.filter((message) => message.role === "assistant")
      .length,
    4,
  );
  assert.deepEqual(errors, []);
  await app.close();
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_DATA_DIR: data,
      YOMNI_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  page = await workspacePage(app);
  const restored = await page.evaluate(
    async ({ sessionId, profileId }) => {
      const saved = await window.yomni.conversations.get(sessionId);
      if (!saved.ok) throw new Error(saved.error.message);
      const completed = await new Promise(async (resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error("Restarted fixture timed out"));
        }, 30000);
        const off = window.yomni.runs.onEvent((event) => {
          if (event.sessionId !== sessionId) return;
          if (event.type === "run.completed" || event.type === "run.failed") {
            clearTimeout(timer);
            off();
            event.type === "run.failed"
              ? reject(new Error(event.message))
              : resolve(event.message);
          }
        });
        try {
          const start = await window.yomni.runs.start({
            sessionId,
            projectId: "default",
            content: "Continue after restarting.",
            selection: { profileId, model: "fixture", reasoningEffort: "none" },
          });
          if (!start.ok) {
            clearTimeout(timer);
            off();
            reject(new Error(start.error.message));
          }
        } catch (error) {
          clearTimeout(timer);
          off();
          reject(error);
        }
      });
      return { saved: saved.value, completed };
    },
    { sessionId: result.saved.id, profileId: result.anthropicProfile },
  );
  assert.equal(restored.completed.content, "PI_ANTHROPIC_OK");
  assert(
    restored.saved.messages
      .filter((message) => message.role === "assistant")
      .every((message) => message.modelBlocks?.[0]?.type === "yomni.pi-message"),
  );
  assert.equal(requests.length, 5);
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify({ requests, result, restored, errors }, null, 2),
  );
  console.log(
    JSON.stringify({
      artifacts,
      requests: requests.length,
      turns: result.turns.length,
      restarted: true,
      errors,
    }),
  );
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
