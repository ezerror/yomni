import { examplePath } from "../../tools/workspace-paths.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { createServer } from "node:http";
const data = await mkdtemp(join(tmpdir(), "df-frontends-"));
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  const last = input.messages.at(-1);
  const delta =
    last?.role === "user" && last.content.includes("验证工具")
      ? {
          tool_calls: [
            {
              index: 0,
              id: "hello-call",
              type: "function",
              function: {
                name: "example_hello",
                arguments: JSON.stringify({ message: "工具真实结果" }),
              },
            },
          ],
        }
      : { content: last?.role === "tool" ? "工具验证完成" : "测试会话已就绪" };
  response.writeHead(200, { "Content-Type": "text/event-stream" });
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
  await page.locator(".workspace").waitFor();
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
    .fill("创建测试会话");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByText("测试会话已就绪", { exact: true })).toBeVisible();
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [directory],
    });
  }, examplePath("plugins/hello"));
  await page.evaluate(async () => {
    await window.modera.plugins.importDirectory();
    const ticket = await window.modera.plugins.prepareEnable(
      "example.hello",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "example.hello",
      null,
      true,
      ticket.value.token,
    );
  });
  await page.getByRole("button", { name: "你好插件", exact: true }).click();
  const guestIds = () =>
    app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .filter((item) => item.getURL().startsWith("df-plugin-ui://"))
        .map((item) => item.id),
    );
  try {
    await expect.poll(async () => (await guestIds()).length).toBe(1);
  } catch (cause) {
    console.log(await page.locator(".plugin-popover").innerText());
    console.log(
      await page.evaluate(() => {
        const e = document.querySelector(".plugin-frontend-surface");
        const r = e.getBoundingClientRect();
        return {
          rect: r.toJSON(),
          hits: [
            [r.x + 1, r.y + 1],
            [r.right - 1, r.bottom - 1],
            [r.x + r.width / 2, r.y + r.height / 2],
          ].map(([x, y]) =>
            document.elementFromPoint(x, y)?.outerHTML.slice(0, 200),
          ),
        };
      }),
    );
    console.log(
      await app.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .map((item) => ({ id: item.id, url: item.getURL() })),
      ),
    );
    throw cause;
  }
  const first = (await guestIds())[0];
  const evaluateGuest = (id, source) =>
    app.evaluate(
      ({ webContents }, args) =>
        webContents.fromId(args.id).executeJavaScript(args.source),
      { id, source },
    );
  await expect
    .poll(() =>
      evaluateGuest(first, "document.getElementById('title').textContent"),
    )
    .toBe("你好插件");
  const isolation = await evaluateGuest(
    first,
    "({node: typeof require, app: typeof window.modera, parentIsSelf: parent === window, sdk: Object.keys(window.moderaPlugin)})",
  );
  assert.equal(isolation.node, "undefined");
  assert.equal(isolation.app, "undefined");
  assert.equal(isolation.parentIsSelf, true);
  const pids = await app.evaluate(
    ({ webContents, BrowserWindow }, id) => [
      webContents.fromId(id).getOSProcessId(),
      BrowserWindow.getAllWindows()[0].webContents.getOSProcessId(),
    ],
    first,
  );
  assert.notEqual(
    pids[0],
    pids[1],
    "Plugin JS must not share the application's renderer process",
  );
  assert.equal(
    await evaluateGuest(
      first,
      "fetch('https://example.com').then(()=>'allowed',()=> 'blocked')",
    ),
    "blocked",
  );
  await page.waitForTimeout(200);
  assert.equal(
    await evaluateGuest(
      first,
      "window.moderaPlugin.action('approve').then(()=> 'allowed',()=> 'blocked')",
    ),
    "blocked",
  );
  await page.waitForTimeout(200);
  await evaluateGuest(
    first,
    "document.getElementById('input').value='自定义 UI 保存成功'; document.getElementById('form').requestSubmit(); true",
  );
  try {
    await expect
      .poll(() =>
        evaluateGuest(first, "document.getElementById('message').textContent"),
      )
      .toBe("自定义 UI 保存成功");
  } catch (cause) {
    console.log(await evaluateGuest(first, "document.body.innerText"));
    throw cause;
  }
  await page.waitForTimeout(200);
  await evaluateGuest(first, "document.getElementById('panel').click(); true");
  await expect(page.getByRole("tab", { name: "问候工作台" })).toBeVisible();
  await expect
    .poll(async () => (await guestIds()).length)
    .toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(600);
  const panelId = (await guestIds()).find((id) => id !== first);
  assert.ok(panelId, "Side panel has its own frontend instance");
  await expect
    .poll(() =>
      evaluateGuest(panelId, "document.getElementById('message').textContent"),
    )
    .toBe("自定义 UI 保存成功");
  await mkdir(resolve("artifacts/desktop/plugin-frontends"), {
    recursive: true,
  });
  await expect
    .poll(() =>
      app.evaluate(
        ({ BrowserWindow }, id) =>
          BrowserWindow.getAllWindows()[0]
            .contentView.children.find((view) => view.webContents?.id === id)
            ?.getVisible(),
        panelId,
      ),
    )
    .toBe(true);
  const png = await app.evaluate(
    async ({ webContents }, id) =>
      (await webContents.fromId(id).capturePage()).toPNG().toString("base64"),
    panelId,
  );
  await writeFile(
    resolve("artifacts/desktop/plugin-frontends/guest.png"),
    Buffer.from(png, "base64"),
  );
  await page.screenshot({
    path: resolve("artifacts/desktop/plugin-frontends/panel.png"),
  });
  await page.evaluate(() => {
    const rect = document.querySelector(".panel-dock").getBoundingClientRect();
    const overlay = document.createElement("div");
    overlay.id = "test-overlay";
    overlay.setAttribute("role", "dialog");
    Object.assign(overlay.style, {
      position: "fixed",
      top: `${rect.top + 150}px`,
      left: `${rect.left + 30}px`,
      width: "90px",
      height: "60px",
      background: "white",
      zIndex: "9999",
    });
    document.body.append(overlay);
  });
  await expect
    .poll(() =>
      app.evaluate(
        ({ BrowserWindow }, id) =>
          BrowserWindow.getAllWindows()[0]
            .contentView.children.find((view) => view.webContents?.id === id)
            ?.getVisible(),
        panelId,
      ),
    )
    .toBe(false);
  await page.evaluate(() => document.getElementById("test-overlay").remove());
  await expect
    .poll(() =>
      app.evaluate(
        ({ BrowserWindow }, id) =>
          BrowserWindow.getAllWindows()[0]
            .contentView.children.find((view) => view.webContents?.id === id)
            ?.getVisible(),
        panelId,
      ),
    )
    .toBe(true);
  // A renderer crash must remove only that surface and automatically replace it.
  await app.evaluate(
    ({ webContents }, id) => webContents.fromId(id).forcefullyCrashRenderer(),
    panelId,
  );
  await expect
    .poll(async () => (await guestIds()).some((id) => id !== panelId))
    .toBe(true);
  await expect(
    page.getByRole("button", { name: "重新加载", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await page.getByRole("button", { name: "关闭标签", exact: true }).click();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("验证工具");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page
    .locator(".tool-approval .plugin-frontend-surface")
    .scrollIntoViewIfNeeded();
  const guestFor = (slot) =>
    app.evaluate(async ({ webContents }, wanted) => {
      for (const item of webContents
        .getAllWebContents()
        .filter((item) => item.getURL().startsWith("df-plugin-ui://"))) {
        try {
          if (
            await item.executeJavaScript(
              `window.moderaPlugin.snapshot().then(s => s.slot === ${JSON.stringify(wanted)})`,
            )
          )
            return item.id;
        } catch {}
      }
      return null;
    }, slot);
  await expect.poll(() => guestFor("tool.approval")).not.toBeNull();
  const approval = await guestFor("tool.approval");
  assert.equal(
    await evaluateGuest(
      approval,
      "window.moderaPlugin.action('save', '伪造').then(()=>'allowed',()=> 'blocked')",
    ),
    "blocked",
  );
  assert.equal(
    await evaluateGuest(
      approval,
      "window.moderaPlugin.openPanel('example.hello.sidebar').then(()=>'allowed',()=> 'blocked')",
    ),
    "blocked",
  );
  await page
    .locator(".tool-approval")
    .getByRole("button", { name: "允许本次", exact: true })
    .click();
  await expect(page.getByText("工具验证完成", { exact: true })).toBeVisible();
  await page.locator(".tool-node > summary").click();
  await page
    .locator(".plugin-tool-result .plugin-frontend-surface")
    .scrollIntoViewIfNeeded();
  try {
    await expect.poll(() => guestFor("tool.result")).not.toBeNull();
  } catch (cause) {
    console.log(await page.locator(".plugin-tool-result").innerText());
    console.log(
      await page
        .locator(".plugin-tool-result .plugin-frontend-surface")
        .boundingBox(),
    );
    throw cause;
  }
  const resultId = await guestFor("tool.result");
  assert.equal(
    await evaluateGuest(
      resultId,
      "window.moderaPlugin.snapshot().then(s => s.view.data.message)",
    ),
    "工具真实结果",
  );
  await page.evaluate(() =>
    window.modera.plugins.setEnabled("example.hello", null, false),
  );
  await expect.poll(async () => (await guestIds()).length).toBe(0);
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  console.log(
    "PASS: custom UI, separate process, network denial, scoped actions, read-only approval, real tool result, panel occlusion, crash containment and disable cleanup",
  );
} finally {
  if (app) await app.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await rm(data, { recursive: true, force: true, maxRetries: 5 });
}
