import { accountPage, setupAdministrator } from "./account-pages.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { enableDefaultAgent } from "./agent-runtime.mjs";
import { createServer } from "node:http";
import { access, mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, relative, resolve, join } from "node:path";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "yomni-tool-slots-"));
const artifacts = resolve(
  "artifacts/desktop/terminal-slots",
  String(Date.now()),
);
await mkdir(artifacts, { recursive: true });
let count = 0,
  app,
  logs = "";
const requests = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url.endsWith("/models")) {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "test" }] }));
    return;
  }
  requests.push(JSON.parse(body));
  const index = count++;
  const args =
    index === 0
      ? {
          command:
            process.platform === "win32"
              ? '$a=Read-Host "VALUE";Write-Output "SLOT_HELLO_$a"'
              : "read a; echo SLOT_HELLO_$a",
          description: "插槽交互验证",
          interactive: true,
        }
      : {
          command:
            process.platform === "win32"
              ? 'Write-Output "SLOT_BACKGROUND";Start-Sleep -Seconds 120'
              : "echo SLOT_BACKGROUND;sleep 120",
          description: "插槽后台验证",
          background: true,
        };
  if (index === 6 || index === 8) {
    args.background = false;
    args.description = index === 6 ? "前台等待完成" : "停止前台命令";
    args.command =
      process.platform === "win32"
        ? `Write-Output "FOREGROUND_STARTED"; Start-Sleep -Seconds ${index === 6 ? 5 : 120}; Write-Output "FOREGROUND_FINISHED"`
        : `echo FOREGROUND_STARTED; sleep ${index === 6 ? 5 : 120}; echo FOREGROUND_FINISHED`;
  }
  const delta =
    index % 2 === 0
      ? {
          tool_calls: [
            {
              index: 0,
              id: `slot-call-${index}`,
              type: "function",
              function: {
                name: index === 4 ? "terminal_session" : "terminal_execute",
                arguments: JSON.stringify(
                  index === 4 ? { action: "list" } : args,
                ),
              },
            },
          ],
        }
      : { content: "任务已处理。" };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
try {
  // Exercise the same portable plugin tree delivered by the product build.
  const pluginRoot = resolve("artifacts/product-plugins");
  await access(join(pluginRoot, "lock.json"));
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
      YOMNI_PLUGINS_DIR: pluginRoot,
      YOMNI_TRUSTED_CORE_PLUGINS_DIR: pluginRoot,
    },
  });
  app.process().stdout.on("data", (b) => {
    logs += b;
  });
  app.process().stderr.on("data", (b) => {
    logs += b;
  });
  const page = await setupAdministrator(app, await accountPage(app), {
    username: "slots",
    displayName: "Slots",
    password: "Terminal-slots-123!",
  });
  page.setDefaultTimeout(20000);
  await page.locator(".workspace").waitFor();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await enableDefaultAgent(app, page);
  await page.evaluate(async (baseUrl) => {
    const ticket = await window.yomni.plugins.prepareEnable("yomni.terminal", true);
    await window.yomni.plugins.setEnabled(
      "yomni.terminal",
      true,
      ticket.value.token,
    );
    await window.yomni.models.saveProfile({
      name: "Fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "test",
      models: ["test"],
      apiKey: "test-only",
    });
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload();
  const send = async (text) => {
    await page.getByRole("textbox", { name: "消息", exact: true }).fill(text);
    await page.getByRole("button", { name: "发送", exact: true }).click();
  };
  const revealLast = async (title) => {
    for (const toggle of await page
      .locator(".yomni-agent-activity-toggle")
      .all()) {
      if ((await toggle.getAttribute("aria-expanded")) === "false")
        await toggle.click();
    }
    // Expanding the activity mounts its virtualized tool asynchronously.
    const summary = page
      .locator(".terminal-tool-presentation .yomni-tool-execution-summary")
      .last();
    if (title) await expect(summary).toContainText(title);
    await expect(summary).toBeVisible();
    if ((await summary.getAttribute("aria-expanded")) === "false")
      await summary.click();
    await expect(summary).toHaveAttribute("aria-expanded", "true");
  };
  await send("测试插槽交互");
  const approval = page.locator(".yomni-agent-tool-approval");
  await expect(approval).toContainText("插槽交互验证");
  await expect(approval.locator(".yomni-agent-terminal")).toHaveCount(1);
  await page.screenshot({ path: join(artifacts, "approval.png") });
  assert.equal(count, 1);
  // Old renderer requests must fail rather than silently adapting.
  assert.equal(
    await page.evaluate(async () => {
      const pending = await window.yomni.approvals.list();
      try {
        await window.yomni.plugins.uiRequest({
          id: "yomni.terminal.approval",
          sessionId: pending[0].sessionId,
          locale: "zh-CN",
          approvalId: pending[0].id,
        });
        return false;
      } catch {
        return true;
      }
    }),
    true,
  );
  await approval
    .getByRole("button", { name: /^(允许|允许本次|Allow|Allow once)$/ })
    .click();
  const input = page.locator(".yomni-agent-terminal").getByRole("textbox");
  await expect(input).toBeVisible();
  await input.fill("Chinese_甲");
  await page
    .locator(".yomni-agent-terminal")
    .getByRole("button", { name: /^(发送|Send)$/ })
    .click();
  await expect.poll(() => count).toBe(2);
  await expect(
    page.locator(".message-content").filter({ hasText: "任务已处理。" }),
  ).toHaveCount(1);
  await expect(page.locator(".send-button")).toHaveAttribute("title", "发送");
  // Expand the activity and terminal result if the host collapsed them on completion.
  await revealLast("插槽交互验证");
  await expect(
    page
      .locator(".terminal-tool-presentation .yomni-tool-execution-badge")
      .first(),
  ).toHaveText("执行终端命令");
  await expect(
    page
      .locator(".terminal-tool-presentation .yomni-tool-execution-target")
      .first(),
  ).toHaveText("插槽交互验证");
  await expect(page.locator(".yomni-agent-terminal")).toContainText(
    "SLOT_HELLO_Chinese_甲",
  );
  await page.screenshot({ path: join(artifacts, "result.png") });
  await send("测试后台插槽");
  await expect(approval).toContainText("插槽后台验证");
  await approval
    .getByRole("button", { name: /^(允许|允许本次|Allow|Allow once)$/ })
    .click();
  await expect.poll(() => count).toBe(4);
  await expect(
    page.locator(".message-content").filter({ hasText: "任务已处理。" }),
  ).toHaveCount(2);
  await expect(page.locator(".send-button")).toHaveAttribute("title", "发送");
  const background = page.locator(".yomni-agent-terminal").last();
  await expect(async () => {
    await revealLast("插槽后台验证");
    await expect(background).toContainText("SLOT_BACKGROUND");
  }).toPass({ timeout: 15000 });
  await page
    .locator(".yomni-tool-execution")
    .last()
    .getByRole("button", { name: /终止|Stop/ })
    .click();
  await expect(background).toContainText(
    /已取消|用户已手动终止|cancelled|Stopped by user/i,
  );
  await page.screenshot({ path: join(artifacts, "stopped.png") });
  await send("列出终端任务");
  // terminal_session also requires process.spawn; it has no custom approval
  // contribution and therefore uses the host's raw-arguments fallback.
  await expect(approval).toBeVisible();
  await approval
    .getByRole("button", { name: /^(允许|允许本次|Allow|Allow once)$/ })
    .click();
  await expect.poll(() => count).toBe(6);
  await expect(
    page.locator(".message-content").filter({ hasText: "任务已处理。" }),
  ).toHaveCount(3);
  await expect(page.locator(".send-button")).toHaveAttribute("title", "发送");
  await expect(async () => {
    await revealLast("管理终端任务");
    await expect(
      page
        .locator(".terminal-tool-presentation .yomni-tool-execution-badge")
        .last(),
    ).toHaveText("管理终端任务");
    await expect(
      page
        .locator(".terminal-tool-presentation .yomni-tool-execution-target")
        .last(),
    ).toHaveText("查看任务列表");
    await expect(page.locator(".yomni-agent-terminal").last()).toContainText(
      "SLOT_BACKGROUND",
    );
  }).toPass({ timeout: 15000 });
  await send("等待普通命令执行完成");
  await expect(approval).toBeVisible();
  await approval
    .getByRole("button", { name: /^(允许|允许本次|Allow|Allow once)$/ })
    .click();
  await revealLast("前台等待完成");
  await expect(page.locator(".yomni-agent-terminal").last()).toContainText(
    "FOREGROUND_STARTED",
  );
  assert.equal(
    count,
    7,
    "foreground output must not trigger another model request",
  );
  await expect.poll(() => count, { timeout: 20000 }).toBe(8);
  const foreground = JSON.parse(
    requests
      .at(-1)
      .messages.filter((m) => m.role === "tool")
      .at(-1).content,
  );
  assert.equal(foreground.status, "completed");
  assert.equal(foreground.sessionId, undefined);
  assert.ok(foreground.output.includes("FOREGROUND_FINISHED"));
  await expect(page.locator(".send-button")).toHaveAttribute("title", "发送");
  await send("停止等待中的普通命令");
  await expect(approval).toBeVisible();
  await approval
    .getByRole("button", { name: /^(允许|允许本次|Allow|Allow once)$/ })
    .click();
  await revealLast("停止前台命令");
  await expect(page.locator(".yomni-agent-terminal").last()).toContainText(
    "FOREGROUND_STARTED",
  );
  assert.equal(count, 9);
  await page
    .locator(".yomni-tool-execution")
    .last()
    .getByRole("button", { name: /终止|Stop/ })
    .click();
  await expect.poll(() => count, { timeout: 15000 }).toBe(10);
  const stopped = JSON.parse(
    requests
      .at(-1)
      .messages.filter((m) => m.role === "tool")
      .at(-1).content,
  );
  assert.equal(stopped.status, "cancelled");
  assert.equal(stopped.stoppedBy, "user");
  assert.equal(stopped.sessionId, undefined);
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        passed: true,
        requests: count,
        scenarios: [
          "approval",
          "interactive-input",
          "live-and-completed-output",
          "background-stop",
          "task-list",
          "foreground-completion",
          "foreground-stop",
          "legacy-rejection",
        ],
        pluginPreparation: "verified-shared-root",
        renderer: "built",
      },
      null,
      2,
    ),
  );
  console.log(
    "Unified terminal slots: authoritative approval, React module loading, interactive input, live/completed output, background stop, foreground completion without polling, foreground stop and legacy rejection passed.",
  );
} catch (error) {
  await writeFile(
    join(artifacts, "failure-state.json"),
    JSON.stringify(
      {
        requests: count,
        windows: await app
          ?.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().map((window) => ({
              url: window.webContents.getURL(),
              visible: window.isVisible(),
              loading: window.webContents.isLoadingMainFrame(),
            })),
          )
          .catch(() => []),
      },
      null,
      2,
    ),
  );
  await writeFile(join(artifacts, "failure.log"), logs + "\n" + error.stack);
  const page = app
    ?.windows()
    .find(
      (w) =>
        w.url().endsWith("/renderer/index.html") ||
        w.url().endsWith("/renderer/index.html#account"),
    );
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  await writeFile(
    join(artifacts, "failure.html"),
    (await page?.content()) ?? "",
  );
  throw error;
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
  const checked = relative(resolve(tmpdir()), resolve(data));
  if (!checked || checked.startsWith("..") || isAbsolute(checked))
    throw new Error("Unsafe test cleanup");
  await rm(data, { recursive: true, force: true });
}
