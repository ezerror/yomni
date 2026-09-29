import { enableDefaultAgent } from "./agent-runtime.mjs";
import { createServer } from "node:http";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const artifacts = resolve("artifacts/desktop", `theme-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(tmpdir(), "modera-theme-"));
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const server = createServer(async (request, response) => {
  for await (const _chunk of request) {
    /* consume the local fixture request */
  }
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const content =
    "## 主题验收\n\n这是 **深色主题** 中的正文、[链接](https://example.com) 和 `行内代码`。\n\n> 引用与普通段落应当清晰区分。\n\n| 页面 | 状态 |\n| --- | --- |\n| 设置与插件 | 已适配 |\n\n```ts\nconst theme = 'dark';\nconsole.log(theme);\n```";
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let app;
const results = [];
try {
  app = await electron.launch({
    colorScheme: null,
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.locator(".settings-nav button").nth(1).click();
  const themeHeading = await page.locator(".theme-settings h1").boundingBox();
  await page.locator(".theme-mode-options button").nth(2).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  assert.equal(
    await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource),
    "dark",
  );
  const colors = await page.locator(".settings-workspace").evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      color: s.color,
      text: s.getPropertyValue("--settings-text").trim(),
      border: s.getPropertyValue("--settings-border").trim(),
    };
  });
  assert.ok(
    colors.text && colors.border,
    "settings variables must not form cycles",
  );
  await page.screenshot({ path: join(artifacts, "theme-dark.png") });
  await page.locator(".settings-nav button").nth(0).click();
  const generalHeading = await page
    .locator(".general-settings h1")
    .boundingBox();
  assert.ok(themeHeading && generalHeading);
  assert.ok(
    Math.abs(themeHeading.x - generalHeading.x) < 1 &&
      Math.abs(themeHeading.y - generalHeading.y) < 1,
    "theme and general settings headings should share page geometry",
  );
  await page.screenshot({ path: join(artifacts, "general-dark.png") });
  await page.locator(".settings-nav button").nth(3).click();
  await expect(page.locator(".extension-row").first()).toBeVisible();
  await page.screenshot({ path: join(artifacts, "plugins-dark.png") });
  await page.evaluate(async () => {
    for (const id of [
      "modera.browser",
      "modera.websearch",
      "modera.memory",
    ]) {
      const plan = await window.modera.plugins.prepareEnable(
        id,
        null,
        true,
      );
      await window.modera.plugins.setEnabled(id, null, true, plan.value.token);
    }
  });
  await enableDefaultAgent(app, page);
  await page.evaluate(async (baseUrl) => {
    const api = window.modera;
    const projectId = (await api.projects.list()).activeId;
    const config = await api.plugins.config("modera.memory", projectId);
    await api.plugins.saveConfig({
      id: "modera.memory",
      projectId,
      revision: config.value.revision,
      overrides: { ...config.value.overrides, automaticLearning: false },
    });
    const profile = await api.models.saveProfile({
      name: "Theme fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "fixture",
      models: ["fixture"],
    });
    const session = await api.conversations.create(projectId).then((result) => result.value);
    window.themeRunDone = false;
    const unsub = api.runs.onEvent((event) => {
      if (event.type === "run.completed" || event.type === "run.failed") {
        window.themeRunDone = event.type;
        unsub();
      }
    });
    await api.runs.start({
      projectId,
      sessionId: session.id,
      content: "检查 Markdown 文字、代码和表格的深色显示",
      selection: {
        profileId: profile.id,
        model: "fixture",
        reasoningEffort: "none",
      },
    });
    return session.id;
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.waitForFunction(() => window.themeRunDone === "run.completed");
  await page.locator(".settings-nav button").nth(2).click();
  await page
    .getByRole("button", { name: "添加 AI 服务", exact: true })
    .click();
  await expect(page.locator(".api-editor")).toBeVisible();
  await page.screenshot({ path: join(artifacts, "api-dialog-dark.png") });
  await page
    .locator(".api-editor")
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  const guest = (code) =>
    app.evaluate(async ({ BrowserWindow }, code) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
        (v) =>
          v.webContents?.getURL().startsWith("df-plugin-ui:") && v.getVisible(),
      );
      return view ? view.webContents.executeJavaScript(code) : null;
    }, code);
  const captureGuest = async (name) => {
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
        (v) =>
          v.webContents?.getURL().startsWith("df-plugin-ui:") && v.getVisible(),
      );
      return (await view.webContents.capturePage()).toPNG().toString("base64");
    });
    await writeFile(join(artifacts, name + ".png"), Buffer.from(png, "base64"));
  };
  // Exercise the same IPC used by theme settings without navigating away from an
  // unsaved plugin form. No guest reload or synthetic media emulation is involved.
  const mode = async (value) => {
    await page.evaluate(async (value) => {
      const stored = JSON.parse(
        localStorage.getItem("modera.theme") || "{}",
      );
      localStorage.setItem(
        "modera.theme",
        JSON.stringify({ ...stored, mode: value }),
      );
      await window.modera.app.setTheme(value);
      document.documentElement.dataset.theme =
        value === "system"
          ? matchMedia("(prefers-color-scheme: dark)").matches
            ? "dark"
            : "light"
          : value;
    }, value);
  };
  for (const name of ["浏览器设置", "代理和搜索引擎", "记忆设置"]) {
    await page
      .locator(".settings-nav")
      .getByRole("button", { name, exact: true })
      .click();
    await expect
      .poll(() =>
        guest("document.querySelector('.df-settings h2')?.textContent"),
      )
      .toBe(name);
    await expect
      .poll(() => guest("matchMedia('(prefers-color-scheme: dark)').matches"))
      .toBe(true);
    await guest(
      "window.themeTestMarker = 'preserved'; (()=>{const input=document.querySelector('input:not([type=checkbox]):not([type=radio])');if(input){Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'unsaved-theme-input');input.dispatchEvent(new Event('input',{bubbles:true}));input.dataset.themeTest='yes'}})()",
    );
    await captureGuest(name + "-dark");
    const dark = await guest(
      "({bg:getComputedStyle(document.documentElement).backgroundColor,text:getComputedStyle(document.documentElement).color})",
    );
    assert.equal(dark.bg, "rgb(29, 32, 39)");
    assert.equal(dark.text, "rgb(229, 231, 237)");
    await mode("light");
    await expect
      .poll(() => guest("matchMedia('(prefers-color-scheme: dark)').matches"))
      .toBe(false);
    assert.equal(
      await guest("getComputedStyle(document.documentElement).backgroundColor"),
      "rgb(255, 255, 255)",
    );
    assert.equal(await guest("window.themeTestMarker"), "preserved");
    assert.equal(
      await guest(
        "!document.querySelector('[data-theme-test]') || document.querySelector('[data-theme-test]').value==='unsaved-theme-input'",
      ),
      true,
    );
    await captureGuest(name + "-light");
    await mode("dark");
    await expect
      .poll(() => guest("matchMedia('(prefers-color-scheme: dark)').matches"))
      .toBe(true);
    results.push({ page: name, dark, liveSwitchPreservesInput: true });
  }
  await mode("system");
  assert.equal(
    await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource),
    "system",
  );
  const systemDark = await app.evaluate(
    ({ nativeTheme }) => nativeTheme.shouldUseDarkColors,
  );
  await expect
    .poll(() => guest("matchMedia('(prefers-color-scheme: dark)').matches"))
    .toBe(systemDark);
  await mode("dark");
  await page.locator(".settings-close").click();
  await page.locator("button.conversation").first().click();
  await expect(
    page.locator(".markdown").getByText("主题验收", { exact: true }),
  ).toBeVisible();
  const documentFrame = page.frameLocator(
    'iframe[data-plugin-document="modera.memory.extract"]',
  );
  await expect(documentFrame.locator("html")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  const overlay = page.frameLocator(
    'iframe[data-plugin-document="modera.memory.activity"]',
  );
  assert.ok(
    (
      await overlay
        .locator("html")
        .evaluate((el) => getComputedStyle(el).colorScheme)
    ).includes("dark"),
    "transparent overlays must support the host color scheme",
  );
  await page.screenshot({ path: join(artifacts, "chat-dark.png") });
  await mode("light");
  await expect(documentFrame.locator("html")).toHaveAttribute(
    "data-theme",
    "light",
  );
  await page.screenshot({ path: join(artifacts, "chat-light.png") });
  await mode("dark");
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page
    .locator(".panel-launcher button")
    .filter({ hasText: "浏览器" })
    .click();
  await expect
    .poll(() => guest("!!document.querySelector('#toolbar')"))
    .toBe(true);
  await expect
    .poll(() => guest("matchMedia('(prefers-color-scheme: dark)').matches"))
    .toBe(true);
  await guest("document.querySelector('#menu-button').click()");
  await expect
    .poll(() => guest("!document.querySelector('#browser-menu').hidden"))
    .toBe(true);
  await captureGuest("browser-panel-dark");
  await mode("light");
  await expect
    .poll(() => guest("matchMedia('(prefers-color-scheme: dark)').matches"))
    .toBe(false);
  await captureGuest("browser-panel-light");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  assert.equal(
    await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource),
    "light",
  );
  await app.close();
  app = await electron.launch({
    colorScheme: null,
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  await expect((await app.firstWindow()).locator("html")).toHaveAttribute(
    "data-theme",
    "light",
  );
  assert.equal(
    await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource),
    "light",
  );
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify({ passed: true, results, systemDark }, null, 2),
  );
  console.log(artifacts);
} catch (error) {
  await writeFile(join(artifacts, "failure.txt"), String(error.stack || error));
  if (app)
    await (
      await app.firstWindow()
    )
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  if (app) await app.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
