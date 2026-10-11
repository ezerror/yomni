import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const data = await mkdtemp(join(tmpdir(), "df-history-index-"));
const artifacts = resolve(
  "artifacts/desktop",
  `memory-history-index-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const results = [];
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body),
    tool = input.messages.findLast((message) => message.role === "tool");
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  if (!tool) {
    response.end(
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "history", type: "function", function: { name: "memory_history", arguments: JSON.stringify({ action: "search", query: "needle archive" }) } }] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
    );
  } else {
    results.push(JSON.parse(tool.content));
    response.end(
      'data: {"choices":[{"delta":{"content":"History checked"}}]}\n\ndata: [DONE]\n\n',
    );
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const launch = () =>
  electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
let app;
try {
  app = await launch();
  let page = await app.firstWindow();
  const state = await page.evaluate(async (baseUrl) => {
    const api = window.modera,
      projectId = (await api.projects.list()).activeId;
    const plan = await api.plugins.prepareEnable(
      "modera.memory",
      projectId,
      true,
    );
    await api.plugins.setEnabled(
      "modera.memory",
      projectId,
      true,
      plan.value.token,
    );
    const profile = await api.models.saveProfile({
      name: "history fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "fixture",
      models: ["fixture"],
    });
    return { projectId, profileId: profile.id };
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await app.close();
  const sourceId = randomUUID(),
    foreignId = randomUUID();
  await mkdir(join(data, "sessions/conversations"), { recursive: true });
  for (const [id, projectId] of [
    [sourceId, state.projectId],
    [foreignId, "other-project"],
  ])
    await writeFile(
      join(data, "sessions/conversations", `${id}.json`),
      JSON.stringify({
        id,
        projectId,
        title: "Archive",
        createdAt: "2026-09-14",
        updatedAt: "2026-09-14",
        messages: Array.from({ length: 1002 }, (_, i) => ({
          id: String(i),
          role: "user",
          createdAt: "2026-09-14",
          content: i === 0 ? "needle archive config/runtime.toml" : "noise",
        })),
      }),
    );
  app = await launch();
  page = await app.firstWindow();
  async function search() {
    const sessionId = await page.evaluate(async (state) => {
      const api = window.modera,
        session = await api.conversations
          .create(state.projectId)
          .then((result) => result.value);
      window.historyEvents = [];
      api.runs.onEvent((event) => window.historyEvents.push(event));
      await api.runs.start({
        projectId: state.projectId,
        sessionId: session.id,
        content: "Check older project history",
        selection: {
          profileId: state.profileId,
          model: "fixture",
          reasoningEffort: "none",
        },
      });
      return session.id;
    }, state);
    await expect
      .poll(
        () =>
          page.evaluate(async (sessionId) => {
            for (const approval of await window.modera.approvals.list())
              if (
                approval.sessionId === sessionId &&
                approval.call.name === "memory_history"
              )
                await window.modera.approvals.resolve(approval.id, true);
            return window.historyEvents.some(
              (event) =>
                event.sessionId === sessionId && event.type === "run.completed",
            );
          }, sessionId),
        { timeout: 15000 },
      )
      .toBe(true);
    return sessionId;
  }
  const caller = await search();
  expect(results.at(-1)).toMatchObject({
    engine: "sqlite-fts5",
    matches: [{ sessionId: sourceId, messageId: "0" }],
    nextCursor: null,
  });
  await page.evaluate(
    async (ids) => {
      for (const id of ids) await window.modera.conversations.delete(id);
    },
    [sourceId, caller],
  );
  for (const id of [sourceId, caller])
    await expect
      .poll(async () => {
        const record = JSON.parse(
          await readFile(
            join(data, "sessions/conversations", `${id}.json`),
            "utf8",
          ),
        );
        return record.pendingPluginCleanup?.owners;
      })
      .toEqual([]);
  await search();
  expect(results.at(-1)).toMatchObject({ engine: "sqlite-fts5", matches: [] });
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      { data, sourceId, foreignId, results, passed: true },
      null,
      2,
    ),
  );
  console.log("Memory history index desktop passed", artifacts);
} catch (error) {
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify({ data, results, error: String(error) }, null, 2),
  );
  throw error;
} finally {
  await app?.close();
  await new Promise((resolve) => server.close(resolve));
}
