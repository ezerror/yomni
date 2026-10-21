import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "modera-write-ui-"));
const artifacts = resolve("artifacts/desktop/workspace-write");
await mkdir(artifacts, { recursive: true });
await writeFile(
  join(data, "plugins.json"),
  JSON.stringify({
    installed: [],
    global: { "pal.filesystem": true },
    projects: {},
  }),
);
const fileInput = { path: "notes/hello.txt", content: "你好，Modera！\n" };
const editInput = {
  path: fileInput.path,
  searchContent: "Modera",
  replaceContent: "插件平台",
};
let phase = 0;
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  assert.equal(JSON.parse(body).messages[0].role, "system");
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const current = phase++;
  const args = current >= 1 ? editInput : fileInput;
  const delta =
    current === 2
      ? { content: "文件已创建并修改。" }
      : {
          tool_calls: [
            {
              index: 0,
              id: `file-${current}`,
              type: "function",
              function: {
                name:
                  current >= 1
                    ? "filesystem_replace_edit"
                    : "filesystem_create",
                arguments: JSON.stringify(args),
              },
            },
          ],
        };
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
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
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(
    (baseUrl) =>
      window.modera.models.saveProfile({
        name: "Test",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "test",
        models: ["test"],
        apiKey: "test-only",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("创建一个问候文件");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.locator(".tool-approval .plugin-diff")).toBeVisible();
  const authority = await page.evaluate(async () => {
    const pending = (await window.modera.approvals.list())[0];
    const projects = await window.modera.projects.list();
    const renderer = (
      await window.modera.plugins.uiList(projects.activeId)
    ).find((item) => item.slot === "pal.tool.approval");
    const view = await window.modera.plugins.uiRequest({
      id: renderer.id,
      sessionId: pending.sessionId,
      approvalId: pending.id,
      locale: "zh-CN",
      tool: { name: "forged", input: { path: "forged.txt" } },
    });
    let rejected = false;
    try {
      await window.modera.plugins.uiRequest({
        id: renderer.id,
        sessionId: pending.sessionId,
        locale: "zh-CN",
      });
    } catch {
      rejected = true;
    }
    return { view, rejected };
  });
  assert.equal(authority.rejected, true);
  assert.ok(JSON.stringify(authority.view).includes(fileInput.path));
  assert.ok(!JSON.stringify(authority.view).includes("forged.txt"));
  await assert.rejects(readFile(join(data, "workspace", fileInput.path)));
  await page
    .locator(".tool-approval")
    .getByRole("button", { name: "允许本次", exact: true })
    .click();
  await expect(page.locator(".tool-node.done")).toHaveCount(1);
  assert.equal(
    await readFile(join(data, "workspace", fileInput.path), "utf8"),
    fileInput.content,
  );
  await page.locator(".tool-node.done > summary").last().click();
  await expect(
    page.locator(".tool-node.done .plugin-tool-result").last(),
  ).toContainText("文件修改已应用");
  await page.screenshot({ path: join(artifacts, "applied.png") });
  await expect(
    page.locator(".tool-approval .plugin-diff .removed"),
  ).toHaveCount(1);
  await expect(page.locator(".tool-approval .plugin-diff .added")).toHaveCount(
    1,
  );
  assert.equal(
    await readFile(join(data, "workspace", fileInput.path), "utf8"),
    fileInput.content,
  );
  await expect(
    page.locator(".tool-approval .plugin-diff .removed"),
  ).toHaveCount(1);
  await page.locator(".tool-approval").scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(artifacts, "edit-approval.png") });
  await page
    .locator(".tool-approval")
    .getByRole("button", { name: "允许本次", exact: true })
    .click();
  await expect(page.locator(".tool-node.done")).toHaveCount(2);
  assert.equal(
    await readFile(join(data, "workspace", fileInput.path), "utf8"),
    "你好，插件平台！\n",
  );
  assert.deepEqual(errors, []);
  console.log(
    "Filesystem UI passed: one call per change, no write before approval, atomic apply, plugin cards.",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true });
}
