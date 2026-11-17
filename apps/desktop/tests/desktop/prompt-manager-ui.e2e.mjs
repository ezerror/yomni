// Browser acceptance of the shipped plugin UI with its real backend and isolated storage.
// YOMNI_PLUGINS_DIR is required; build prompt-manager and default-agent first.
import { chromium, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import assert from "node:assert/strict";
import { pluginPath } from "../../tools/workspace-paths.mjs";

const require = createRequire(import.meta.url);
const data = await mkdtemp(join(tmpdir(), "yomni-prompt-ui-"));
const ui = pluginPath("prompt-manager", "dist", "ui");
const { activate } = require(pluginPath("prompt-manager", "dist", "index.cjs"));
const agent = await require(
  pluginPath("default-agent", "dist", "index.cjs"),
).activate();
const blocks = [
  { owner: "yomni.default-agent", ...agent.promptPolicy, kind: "base" },
  {
    owner: "yomni.search",
    id: "tool-guidance",
    source: "yomni-manifest.json",
    kind: "guidance",
    text: "先搜索相关代码，再读取必要的文件。引用具体路径，避免猜测。",
  },
  {
    owner: "example.instructions",
    id: "AGENTS.md",
    source: "AGENTS.md",
    kind: "project",
    text: "## 项目约定\n\n使用 TypeScript，遵循现有代码风格。\n修改后运行相关测试。\n普通项目文档统一放在 docs 目录。",
  },
];
const plugin = await activate({
  storagePath: data,
  promptDocuments: { inspect: async () => structuredClone(blocks) },
});
const context = {
  projectId: "project-one",
  signal: new AbortController().signal,
};
const server = createServer(async (request, response) => {
  try {
    if (request.url?.startsWith("/host")) {
      const wide = request.url !== "/host?width=standard";
      const css = await readFile(
        new URL(
          "../../src/renderer/src/features/settings/settings.css",
          import.meta.url,
        ),
        "utf8",
      );
      response.setHeader("Content-Type", "text/html");
      response.end(
        `<meta charset="utf-8"><style>${css.replace(/@import[^;]+;/g, "")} *{box-sizing:border-box} body{margin:0} .desktop-settings-ui{height:100vh} .yomni-settings-workspace{display:grid;grid-template-columns:240px 1fr} iframe{display:block;width:100%;height:100%;border:0} .host-nav{background:#17191d;color:#ccc;padding:36px}</style><div class="desktop-settings-ui"><div class="yomni-settings-workspace"><nav class="host-nav">设置<br><br>系统提示词</nav><div class="yomni-settings-workspace-content"><div class="settings-content plugin-settings-content${wide ? " plugin-settings-wide" : ""}"><div class="plugin-settings-layer active"><iframe src="/settings.html"></iframe></div></div></div></div></div>`,
      );
      return;
    }
    const name =
      decodeURIComponent(
        new URL(request.url, "http://localhost").pathname,
      ).slice(1) || "settings.html";
    const path = resolve(ui, name);
    if (!path.startsWith(resolve(ui) + sep))
      throw new Error("Invalid resource path");
    response.setHeader(
      "Content-Type",
      path.endsWith(".js")
        ? "text/javascript"
        : path.endsWith(".css")
          ? "text/css"
          : "text/html",
    );
    response.end(await readFile(path));
  } catch {
    response.writeHead(404);
    response.end();
  }
});
let browser;
try {
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  browser = await chromium.launch({
    channel:
      process.env.YOMNI_TEST_BROWSER ??
      process.env.YOMNI_TEST_BROWSER ??
      "msedge",
    headless: true,
  });
  const page = await browser.newPage({
    viewport: { width: 1800, height: 960 },
    colorScheme: "light",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction("promptAction", async (id, value) =>
    plugin.commands
      .find((command) => command.id === id)
      .run(value, { context }),
  );
  await page.addInitScript(() => {
    window.yomniPlugin = {
      snapshot: async () => ({
        locale: "zh-CN",
        slot: "yomni.ui.settings",
        view: {
          data: {
            projectId: "project-one",
            pluginNames: {
              "yomni.default-agent": "默认智能体",
              "example.instructions": "项目约定",
              "yomni.search": "代码搜索",
            },
          },
          children: [],
        },
      }),
      ready: async () => {},
      openSettings: async (page) => {
        window.lastSettingsPage = page;
      },
      onChanged: () => () => {},
      onThemeChanged: () => () => {},
      command: { execute: (id, value) => window.promptAction(id, value) },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/settings.html`);
  const base = page.getByRole("group", {
    name: "编辑提示词: yomni.default-agent",
  });
  const project = page.getByRole("group", { name: "编辑提示词: AGENTS.md" });
  await expect(base).toContainText("你是 Yomni");
  await expect(page.getByRole("complementary")).toHaveCount(0);
  await base.click({ position: { x: 140, y: 260 } });
  await expect(page.getByRole("complementary")).toContainText("默认智能体");
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".prompt-annotation")).opacity ===
      "1",
  );
  const output =
    process.env.YOMNI_VISUAL_OUTPUT ??
    process.env.YOMNI_VISUAL_OUTPUT ??
    resolve("artifacts/prompt-manager");
  await mkdir(output, { recursive: true });
  const documentBounds = await page.locator(".prompt-document").boundingBox();
  const annotationBounds = await page.getByRole("complementary").boundingBox();
  assert.ok(
    documentBounds.width > 850,
    "Document uses the available manuscript width",
  );
  assert.ok(
    annotationBounds.x >= documentBounds.x + documentBounds.width + 30,
    "Annotation is outside the document",
  );
  await expect(
    base.getByRole("heading", { name: "工作方式", exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: join(output, "prompt-document-light.png") });
  await page.getByRole("button", { name: "默认智能体", exact: true }).click();
  assert.equal(
    await page.evaluate(() => window.lastSettingsPage),
    "plugin-details:yomni.default-agent",
  );
  await page.getByRole("button", { name: "关闭批注" }).click();
  await page
    .getByRole("combobox", { name: "保存范围" })
    .selectOption("project");
  await project.dblclick();
  await page
    .getByRole("textbox", { name: "编辑提示词: AGENTS.md" })
    .fill(
      "## 项目约定\n\n使用 **TypeScript**。\n回复和进度说明使用中文。\n\n- [x] 完成检查\n- 保留约定\n\n```ts\nconst ready = true;\n```\n\n| 项目 | 状态 |\n| --- | --- |\n| 测试 | 通过 |\n\n[参考](https://example.com)",
    );
  await page.getByRole("button", { name: "完成编辑" }).click();
  await expect(
    project.getByRole("heading", { name: "项目约定" }),
  ).toBeVisible();
  await expect(page.getByRole("complementary")).toContainText("项目约定");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("已保存");
  const edits = await plugin.promptEditor.edits(context);
  assert.equal(edits[0].owner, "example.instructions");
  assert.match(edits[0].text, /回复和进度说明使用中文/);
  assert.match(edits[0].text, /\*\*TypeScript\*\*/);
  assert.match(edits[0].text, /- \[x\] 完成检查/);
  assert.match(edits[0].text, /\[参考\]\(https:\/\/example.com\)/);
  await expect(project.locator("strong")).toHaveText("TypeScript");
  await expect(project.locator("table")).toContainText("通过");
  await expect(project.locator("pre code")).toHaveText("const ready = true;\n");
  await expect(project.getByRole("checkbox")).toBeChecked();
  const state = await plugin.commands
    .find((command) => command.id === "yomni.prompt-manager.read")
    .run({ scope: "project" }, { context });
  assert.equal(state.projectId, "project-one");
  await page.getByRole("button", { name: "停用", exact: true }).click();
  await page.getByRole("button", { name: "纯文本预览" }).click();
  await expect(page.locator(".prompt-final")).not.toContainText(
    "回复和进度说明使用中文",
  );
  await page.getByRole("button", { name: "返回编辑" }).click();
  const fold = page.locator(".prompt-fold");
  await expect(fold).not.toHaveAttribute("open", "");
  await expect(fold.locator(".prompt-fold-content")).toBeHidden();
  await fold.locator("summary").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: join(output, "prompt-disabled-collapsed.png"),
  });
  await fold.locator("summary").click();
  await expect(fold).toHaveAttribute("open", "");
  await expect(fold.locator(".prompt-fold-content")).toBeVisible();
  await expect(fold).toContainText("回复和进度说明使用中文");
  await page.screenshot({ path: join(output, "prompt-disabled-expanded.png") });
  await page.getByRole("button", { name: "纯文本预览" }).click();
  await expect(page.locator(".prompt-final")).not.toContainText(
    "回复和进度说明使用中文",
  );
  await page.getByRole("button", { name: "返回编辑" }).click();
  await fold.locator("summary").click();
  await page.getByRole("button", { name: "恢复", exact: true }).click();
  await expect(project).toContainText("修改后运行相关测试");
  await project.dblclick();
  await page
    .getByRole("textbox", { name: "编辑提示词: AGENTS.md" })
    .fill("待保存的草稿");
  await page.getByRole("button", { name: "完成编辑" }).click();
  await page.getByRole("combobox", { name: "保存范围" }).selectOption("global");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "继续编辑" }).click();
  await expect(project).toHaveText("待保存的草稿");
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await page.getByRole("button", { name: "放弃修改" }).click();
  await project.click();
  await page.getByRole("button", { name: "查看原文" }).click();
  await expect(page.locator(".annotation-original")).toContainText(
    "修改后运行相关测试",
  );
  await page.screenshot({ path: join(output, "prompt-source-annotation.png") });
  await page.screenshot({
    path: join(output, "prompt-document-full.png"),
    fullPage: true,
  });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await base.click({ position: { x: 140, y: 260 } });
  await page.screenshot({ path: join(output, "prompt-document-dark.png") });
  await page.setViewportSize({ width: 640, height: 900 });
  await expect(base).toBeVisible();
  await expect(page.locator(".prompt-range .prompt-annotation")).toBeVisible();
  const narrowCard = await page.getByRole("complementary").boundingBox();
  const narrowText = await base.boundingBox();
  assert.ok(
    narrowCard.y >= narrowText.y + narrowText.height,
    "Narrow annotation follows its source without covering text",
  );
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    ),
    false,
  );
  await page.screenshot({ path: join(output, "prompt-document-narrow.png") });
  await page.setViewportSize({ width: 1680, height: 1050 });
  await page.goto(`http://127.0.0.1:${server.address().port}/host`);
  // The same host CSS preserves the original width for ordinary plugin pages.
  await page.goto(
    `http://127.0.0.1:${server.address().port}/host?width=standard`,
  );
  assert.equal(
    await page
      .locator(".settings-content")
      .evaluate((el) => el.getBoundingClientRect().width),
    980,
  );
  await page.goto(`http://127.0.0.1:${server.address().port}/host`);
  const guest = page.frameLocator("iframe");
  const hostWidth = await page
    .locator(".settings-content")
    .evaluate((el) => el.getBoundingClientRect().width);
  assert.ok(hostWidth > 980, "Host no longer caps plugin settings at 980px");
  for (const width of [2100, 1680, 1280, 900]) {
    await page.setViewportSize({ width, height: 1050 });
    await page.goto(
      `http://127.0.0.1:${server.address().port}/host?width=standard`,
    );
    const ordinary = await page.locator(".settings-content").boundingBox();
    await page.goto(`http://127.0.0.1:${server.address().port}/host`);
    const source = guest.getByRole("group", {
      name: "编辑提示词: yomni.default-agent",
    });
    await source.click({ position: { x: 100, y: 100 } });
    const text = await source.boundingBox();
    const document = await guest.locator(".prompt-document").boundingBox();
    const header = await guest.locator(".prompt-header").boundingBox();
    assert.equal(
      document.x,
      ordinary.x + 24,
      "Document uses ordinary settings alignment",
    );
    assert.equal(
      document.width,
      ordinary.width - 48,
      "Document uses ordinary settings width",
    );
    assert.equal(header.x, document.x, "Toolbar starts at the document edge");
    assert.equal(
      header.width,
      document.width,
      "Toolbar ends at the document edge",
    );
    await expect(guest.getByRole("complementary")).toBeAttached();
    const card = await guest.getByRole("complementary").boundingBox();
    const iframeWidth = await page
      .locator("iframe")
      .evaluate((el) => el.getBoundingClientRect().width);
    if (iframeWidth >= 1580)
      assert.ok(
        card.x > text.x + text.width,
        "Wide host annotation is in the right margin",
      );
    else
      assert.ok(
        card.y >= text.y + text.height,
        "Narrow host annotation follows the source",
      );
    assert.equal(
      await guest.locator("html").evaluate((el) => el.scrollWidth > innerWidth),
      false,
    );
    await page.screenshot({ path: join(output, `prompt-host-${width}.png`) });
  }
  assert.deepEqual(errors, []);
  console.log(
    "Prompt document UI passed: edit, source annotations, scoped save, preview, disable, restore, unsaved draft, dark and narrow layouts.",
  );
} finally {
  await browser?.close();
  server.close();
  assert.ok(
    resolve(data).startsWith(resolve(tmpdir()) + sep + "yomni-prompt-ui-"),
  );
  await rm(data, { recursive: true, force: true });
}
