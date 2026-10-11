import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "df-websearch-e2e-"));
const artifacts = resolve("artifacts/desktop/websearch");
await mkdir(artifacts, { recursive: true });
let calls = 0;
let result;
let searchResult;
const toolResults = [];
const failure = process.env.DF_WEB_FAILURE === "1";
let mainErrors = "";
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const last = JSON.parse(body).messages.at(-1);
  if (last?.role === "tool") {
    const value = JSON.parse(last.content);
    toolResults.push(value);
    if (value.engine) searchResult = value;
    else result = value;
  }
  const delta =
    calls++ < 2
      ? {
          tool_calls: [
            {
              index: 0,
              id: `web-test-${calls}`,
              type: "function",
              function: {
                name: calls === 1 ? "web_search" : "web_fetch",
                arguments: JSON.stringify(
                  calls === 1
                    ? { query: "Puppeteer documentation", maxResults: 3 }
                    : { url: "https://example.com" },
                ),
              },
            },
          ],
        }
      : { content: "网页验证完成" };
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  app.process().stderr.on("data", (chunk) => {
    mainErrors = (mainErrors + chunk.toString()).slice(-30000);
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const projectId = await page.evaluate(
    async () => (await window.modera.projects.list()).activeId,
  );
  await page.evaluate(async (failure) => {
    const config = await window.modera.plugins.config("modera.websearch", null);
    await window.modera.plugins.saveConfig({
      id: "modera.websearch",
      projectId: null,
      revision: config.value.revision,
      overrides: failure
        ? { browserPath: "D:/missing-fixture-browser/chrome.exe" }
        : {},
    });
  }, failure);
  await page.evaluate(async (baseUrl) => {
    await window.modera.models.saveProfile({
      name: "Test",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "test",
      models: ["test"],
      apiKey: "test-only",
    });
    for (const id of ["modera.websearch", "modera.browser"]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
    }
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload();
  // Network smoke uses only a public example page and the local fake model.
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("读取示例网页");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  for (let index = 0; index < 2; index++) {
    await page.getByRole("button", { name: "允许本次", exact: true }).click();
    if (index === 0) {
      await expect(
        page.getByText("正在搜索网页…", { exact: true }),
      ).toBeVisible({
        timeout: 5000,
      });
      await page
        .locator(".plugin-progress")
        .screenshot({ path: join(artifacts, "search-progress.png") });
    }
    await expect.poll(() => calls, { timeout: 40000 }).toBe(index + 2);
  }
  if (failure) {
    assert.equal(toolResults.length, 2);
    assert.ok(
      toolResults.every((result) =>
        result.error?.includes("BROWSER_NOT_FOUND"),
      ),
    );
    const states = await page.evaluate(async (projectId) => {
      const session = (
        await window.modera.conversations
          .list(projectId)
          .then((result) => result.value)
      )[0];
      const request = {
        id: "modera.websearch.search-result",
        sessionId: session.id,
        locale: "en",
        tool: { name: "web_search", input: {}, result: '{"results":[]}' },
      };
      return [
        await window.modera.plugins.uiRequest({
          ...request,
          toolCallId: "web-test-1",
        }),
        await window.modera.plugins.uiRequest({
          ...request,
          toolCallId: "not-yet-persisted",
        }),
      ];
    }, projectId);
    assert.equal(states[0].title, "Tool failed");
    assert.ok(states[0].children[0].text.includes("BROWSER_NOT_FOUND"));
    assert.equal(states[1].title, "Waiting for tool result");
  } else {
    assert.equal(searchResult.status, "ok");
    assert.equal(searchResult.engine, "bing");
    await page.getByText("网页验证完成", { exact: true }).waitFor();
    const searchTool = page
      .locator("details.tool-node")
      .filter({ has: page.locator('summary[title="web_search"]') });
    if (!(await searchTool.evaluate((element) => element.open)))
      await searchTool.locator("summary").click();
    await expect(
      page.locator(".plugin-tool-scroll .plugin-result-item"),
    ).toHaveCount(searchResult.results.length);
    await expect(
      page.locator(".plugin-tool-scroll .plugin-result-item").first(),
    ).toBeVisible();
    await page
      .locator(".plugin-tool-scroll")
      .screenshot({ path: join(artifacts, "search-card.png") });
    assert.equal(result.title, "Example Domain");
    assert.ok(result.text.includes("Example Domain"));
    const tool = page
      .locator("details")
      .filter({ has: page.locator('summary[title="web_fetch"]') })
      .last();
    if (!(await tool.evaluate((element) => element.open)))
      await tool.locator('summary[title="web_fetch"]').click();
    await page
      .locator(".plugin-tool-result")
      .getByRole("link", { name: "Example Domain", exact: true })
      .click();
    await expect
      .poll(
        () =>
          app.evaluate(({ webContents }) =>
            webContents
              .getAllWebContents()
              .some((wc) => wc.getURL().startsWith("https://example.com")),
          ),
        { timeout: 15000 },
      )
      .toBe(true);
    await page.screenshot({ path: join(artifacts, "fetch-preview.png") });
  }
  assert.ok(
    !mainErrors.includes("Error occurred in handler for 'plugins:ui-request'"),
    mainErrors,
  );
  await page.evaluate(() =>
    window.modera.plugins.setEnabled("modera.websearch", null, false),
  );
  assert.deepEqual(errors, []);
  console.log(
    failure
      ? "WebSearch failure regression passed: failed results and pending IPC requests produce no UI handler errors."
      : "WebSearch desktop passed: default Bing search, real fetch, result cards, sidebar preview and no UI handler errors.",
  );
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
