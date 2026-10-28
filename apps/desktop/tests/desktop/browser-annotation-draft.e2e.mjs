import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { createTestRenderer } from "./dev-renderer.mjs";

const data = await mkdtemp(join(tmpdir(), "browser-annotation-draft-"));
const output = resolve("artifacts/desktop/browser-annotation-draft");
await mkdir(output, { recursive: true });
const record = {
  id: randomUUID(),
  projectId: "default",
  title: "Annotation fixture",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  messages: [],
};
await mkdir(join(data, "data/conversations/conversations"), {
  recursive: true,
});
await mkdir(join(data, "project"));
await mkdir(join(data, "data/projects"), { recursive: true });
const extensionRoot = join(data, "extension");
await mkdir(extensionRoot);
await writeFile(
  join(extensionRoot, "manifest.json"),
  JSON.stringify({
    manifest_version: 3,
    name: "Host extension fixture",
    version: "1.0.0",
    content_scripts: [{ matches: ["http://127.0.0.1/*"], js: ["content.js"] }],
    action: { default_popup: "popup.html" },
  }),
);
await writeFile(
  join(extensionRoot, "content.js"),
  "document.documentElement.dataset.extensionFixture = 'active';",
);
await writeFile(join(extensionRoot, "popup.html"), "<h1>Fixture popup</h1>");
await writeFile(
  join(data, "data/projects/projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "Fixture",
        source: "local",
        path: join(data, "project"),
      },
    ],
  }),
);
await writeFile(
  join(data, "data/conversations/conversations", record.id + ".json"),
  JSON.stringify(record),
);
await writeFile(
  join(data, "data/conversations/index.json"),
  JSON.stringify([{ ...record, messages: undefined }]),
);
const server = createServer((_req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(
    '<title>Annotation page</title><style>body{font:18px Arial;padding:24px;background:#eef3fa}button{font:inherit;padding:12px}</style><button id="target">A selected element</button><p>Page context for the comment.</p>',
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/`;
let app;
let logs = "";
const renderer = await createTestRenderer(data);
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      PAL_TEST_DATA: data,
      ELECTRON_RENDERER_URL: renderer?.resolvedUrls.local[0] ?? "",
    },
  });
  app.process().stdout.on("data", (chunk) => {
    logs += chunk;
  });
  app.process().stderr.on("data", (chunk) => {
    logs += chunk;
  });
  let page = await app.firstWindow();
  await page.waitForFunction(() => !!window.pal);
  if (
    await page.evaluate(
      async () => (await window.pal.userAccounts.session()).setupRequired,
    )
  ) {
    await page.evaluate(
      (password) =>
        window.pal.userAccounts.setup({
          username: "browser-fixture",
          displayName: "Browser fixture",
          password,
        }),
      randomUUID(),
    );
  }
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows())
          if (
            await candidate
              .locator(".workspace")
              .count()
              .catch(() => 0)
          ) {
            page = candidate;
            return true;
          }
        return false;
      },
      { timeout: 25000 },
    )
    .toBe(true);
  page.setDefaultTimeout(15000);
  await page
    .locator(".conversation-row")
    .filter({ hasText: record.title })
    .first()
    .click();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("Existing draft.");
  await page.evaluate(async () => {
    const ticket = await window.pal.plugins.prepareEnable(
      "pal.browser",
      null,
      true,
    );
    await window.pal.plugins.setEnabled(
      "pal.browser",
      null,
      true,
      ticket.value.token,
    );
  });
  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get("plugins:host-panel-open");
    globalThis.browserPanel = null;
    ipcMain.removeHandler("plugins:host-panel-open");
    ipcMain.handle("plugins:host-panel-open", async (...args) => {
      const panel = await original(...args);
      if (args[1]?.id === "pal.browser.preview")
        globalThis.browserPanel = panel;
      return panel;
    });
  });
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page.getByRole("button", { name: /^(浏览器|Browser)/ }).click();
  await expect(page.locator(".browser-panel")).toBeVisible();
  await expect
    .poll(() => app.evaluate(() => globalThis.browserPanel?.token))
    .toBeTruthy();
  const token = await app.evaluate(() => globalThis.browserPanel.token);
  const command = (input) =>
    page.evaluate(
      ({ token, input }) =>
        window.pal.plugins.hostPanelCall(token, "web-command", input),
      { token, input },
    );
  await command({ type: "navigate", url });
  let guestId;
  await expect
    .poll(async () => {
      guestId = await app.evaluate(
        ({ webContents }, url) =>
          webContents.getAllWebContents().find((wc) => wc.getURL() === url)?.id,
        url,
      );
      return guestId;
    })
    .toBeTruthy();
  const select = async () => {
    await command({ type: "annotation-start", mode: "element" });
    await app.evaluate(async ({ webContents }, id) => {
      const wc = webContents.fromId(id);
      const point = await wc.executeJavaScript(
        "(()=>{const r=document.getElementById('target').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()",
      );
      wc.sendInputEvent({ type: "mouseMove", ...point });
      wc.sendInputEvent({
        type: "mouseDown",
        ...point,
        button: "left",
        clickCount: 1,
      });
      wc.sendInputEvent({
        type: "mouseUp",
        ...point,
        button: "left",
        clickCount: 1,
      });
    }, guestId);
    await expect(page.locator(".browser-comment-editor")).toBeVisible();
  };
  await command({ type: "annotation-start", mode: "element" });
  await expect(
    page.getByText(
      "点击任意位置添加批注，也可拖动选取区域。按住空格键可暂时操作网页。",
      { exact: true },
    ),
  ).toBeVisible();
  const hint = page
    .locator(".mu-tooltip")
    .filter({ hasText: "点击任意位置添加批注" });
  await expect(hint).toHaveCSS("border-radius", "20px");
  await expect(hint).toHaveCSS("padding", "4px 8px");
  const toolbar = page.locator(".browser-annotation-toolbar");
  const viewport = page.locator(".browser-viewport");
  await expect(toolbar).toBeVisible();
  const toolbarBox = await toolbar.boundingBox();
  const viewportBox = await viewport.boundingBox();
  assert(
    Math.abs(
      toolbarBox.x +
        toolbarBox.width / 2 -
        (viewportBox.x + viewportBox.width / 2),
    ) < 3,
  );
  assert(
    viewportBox.y + viewportBox.height - (toolbarBox.y + toolbarBox.height) >=
      25,
  );
  const dragHandle = page.getByRole("button", {
    name: "移动工具栏",
    exact: true,
  });
  const handleBox = await dragHandle.boundingBox();
  await page.mouse.move(
    handleBox.x + handleBox.width / 2,
    handleBox.y + handleBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    handleBox.x + handleBox.width / 2 - 40,
    handleBox.y + handleBox.height / 2 - 60,
    { steps: 8 },
  );
  await page.mouse.up();
  await expect
    .poll(async () => {
      const b = await toolbar.boundingBox();
      return Math.round(b.y - toolbarBox.y);
    })
    .toBeLessThan(-45);
  await expect
    .poll(async () => {
      const b = await toolbar.boundingBox();
      return Math.round(b.x - toolbarBox.x);
    })
    .toBeLessThan(-25);
  await dragHandle.focus();
  await page.keyboard.press("Home");
  await expect
    .poll(async () => {
      const b = await toolbar.boundingBox();
      return Math.abs(b.y - toolbarBox.y);
    })
    .toBeLessThan(2);
  await dragHandle.hover();
  const dragTooltip = page
    .locator(".mu-tooltip")
    .filter({ hasText: "拖动工具栏" });
  await expect(dragTooltip).toBeVisible();
  await expect(dragTooltip).toHaveCSS("border-radius", "20px");
  await page.screenshot({
    path: join(output, "annotation-toolbar-tooltip.png"),
  });
  const pointerCheck = await app.evaluate(async ({ webContents }, id) => {
    const wc = webContents.fromId(id);
    const cursor = await wc.executeJavaScript(
      "getComputedStyle(document.getElementById('target')).cursor",
    );
    const frame = () =>
      wc.executeJavaScript(
        "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))",
      );
    const point = await wc.executeJavaScript(
      "(() => { const r = document.getElementById('target').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()",
    );
    await frame();
    const initial = (await wc.capturePage()).toBitmap();
    wc.sendInputEvent({ type: "mouseMove", ...point });
    await frame();
    const hovered = (await wc.capturePage()).toBitmap();
    wc.sendInputEvent({ type: "mouseLeave", x: -1, y: point.y });
    await frame();
    const left = (await wc.capturePage()).toBitmap();
    wc.sendInputEvent({ type: "mouseEnter", ...point });
    wc.sendInputEvent({ type: "mouseMove", ...point });
    await frame();
    const returned = (await wc.capturePage()).toBitmap();
    return {
      nativeCursor: cursor.startsWith('url("data:image/svg+xml,'),
      highlighted: !initial.equals(hovered),
      cleared: initial.equals(left),
      restored: !initial.equals(returned),
    };
  }, guestId);
  assert.deepEqual(pointerCheck, {
    nativeCursor: true,
    highlighted: true,
    cleared: true,
    restored: true,
  });
  await app.evaluate(async ({ webContents }, id) => {
    const wc = webContents.fromId(id);
    const point = await wc.executeJavaScript(
      "(() => { const r = document.getElementById('target').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()",
    );
    wc.sendInputEvent({
      type: "mouseDown",
      ...point,
      button: "left",
      clickCount: 1,
    });
    wc.sendInputEvent({ type: "mouseMove", x: point.x + 20, y: point.y + 20 });
    wc.sendInputEvent({ type: "mouseLeave", x: -1, y: point.y });
    wc.sendInputEvent({ type: "mouseEnter", ...point });
    wc.sendInputEvent({
      type: "mouseUp",
      ...point,
      button: "left",
      clickCount: 1,
    });
    await wc.executeJavaScript(
      "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))",
    );
  }, guestId);
  expect(
    (await command({ type: "state" })).annotations?.selection,
  ).toBeUndefined();
  await app.evaluate(({ webContents }, id) => {
    webContents
      .fromId(id)
      .sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    webContents.fromId(id).sendInputEvent({ type: "keyUp", keyCode: "Escape" });
  }, guestId);
  await expect
    .poll(
      async () =>
        (await command({ type: "state" })).annotations?.selecting ?? null,
    )
    .toBeNull();
  await select();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const theme of ["light", "dark"]) {
    await page.evaluate(async (mode) => {
      const theme = await import("/src/app/theme.ts");
      theme.saveThemePreferences({ ...theme.readThemePreferences(), mode });
    }, theme);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
      .toBe(theme);
    await expect
      .poll(() =>
        page
          .locator(".browser-comment-editor")
          .evaluate((node) =>
            node.closest("[data-theme]")?.getAttribute("data-theme"),
          ),
      )
      .toBe(theme);
    await expect
      .poll(() =>
        page
          .locator(".browser-comment-editor")
          .evaluate((node) => Math.round(node.getBoundingClientRect().width)),
      )
      .toBe(294);
    await expect(page.locator("[role=dialog]")).toHaveCount(0);
    await page.screenshot({ path: join(output, `annotation-${theme}.png`) });
    await page.getByRole("button", { name: "调整样式" }).hover();
    const styleTooltip = page
      .locator(".mu-tooltip")
      .filter({ hasText: "调整样式" });
    await expect(styleTooltip).toBeVisible();
    await expect(styleTooltip).toHaveCSS("border-radius", "20px");
    await expect(styleTooltip).toHaveAttribute("data-theme", theme);
    await page.getByRole("button", { name: "调整样式" }).click();
    await expect(page.locator(".browser-comment-styles")).toBeVisible();
    await page.screenshot({
      path: join(output, `annotation-styles-${theme}.png`),
    });
    await page.getByRole("button", { name: "调整样式" }).click();
  }
  await page
    .locator(".browser-comment-editor textarea")
    .fill("Unsaved annotation");
  await page.locator(".browser-comment-editor textarea").press("Escape");
  await expect(page.locator(".browser-comment-editor")).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await command({ type: "state" })).annotations?.selecting ?? null,
    )
    .toBeNull();
  await select();
  const targetColor = () =>
    app.evaluate(
      ({ webContents }, id) =>
        webContents
          .fromId(id)
          .executeJavaScript(
            "getComputedStyle(document.getElementById('target')).color",
          ),
      guestId,
    );
  const originalColor = await targetColor();
  await page.getByRole("button", { name: "调整样式" }).click();
  await page.getByLabel("文字颜色", { exact: true }).fill("rgb(255, 0, 0)");
  await expect.poll(targetColor).toBe("rgb(255, 0, 0)");
  await command({ type: "annotation-dismiss" });
  await expect.poll(targetColor).toBe(originalColor);
  await select();
  await page.getByRole("button", { name: "调整样式" }).click();
  await page.getByLabel("文字颜色", { exact: true }).fill("rgb(255, 0, 0)");
  await expect.poll(targetColor).toBe("rgb(255, 0, 0)");
  await page.screenshot({ path: join(output, "annotation-styles-dark.png") });
  await page
    .locator(".browser-comment-editor textarea")
    .fill("Please review this element.");
  await page.getByRole("button", { name: "保存批注", exact: true }).click();
  await expect(page.locator(".browser-comment-editor")).toHaveCount(0);
  const draft = await page.evaluate(
    ({ sessionId }) => {
      const entries = Object.entries(localStorage).filter(
        ([key]) =>
          key.includes(sessionId) && key.startsWith("pal.composer.draft.v1:"),
      );
      return entries
        .map(([, value]) => JSON.parse(value))
        .find((value) =>
          value.attachments?.some((file) => file.browserAnnotation),
        );
    },
    { sessionId: record.id },
  );
  assert(draft && draft.attachments.length === 1);
  assert.match(draft.input, /^Existing draft\./);
  assert.equal(draft.input, "Existing draft.");
  assert.match(
    draft.attachments[0].browserAnnotation.context,
    /Page context for the comment/,
  );
  assert.match(draft.attachments[0].browserAnnotation.context, /#target/);
  assert.match(
    draft.attachments[0].browserAnnotation.context,
    /Style changes:.*rgb\(255, 0, 0\)/,
  );
  await expect.poll(targetColor).toBe(originalColor);
  const pill = page.getByRole("button", { name: "1 条批注", exact: true });
  await expect(pill).toBeVisible();
  await pill.hover();
  await expect(page.locator(".browser-annotation-popover")).toBeVisible();
  await expect(page.locator(".browser-annotation-popover")).toHaveCSS(
    "clip-path",
    "none",
  );
  await page.screenshot({ path: join(output, "annotation-preview-dark.png") });
  await page.getByRole("button", { name: "编辑批注", exact: true }).click();
  await expect(page.locator(".browser-comment-editor textarea")).toHaveValue(
    "Please review this element.",
  );
  await expect.poll(targetColor).toBe("rgb(255, 0, 0)");
  const originalButton = page.getByRole("button", {
    name: "按住查看原网页",
    exact: true,
  });
  const originalBox = await originalButton.boundingBox();
  await page.mouse.move(
    originalBox.x + originalBox.width / 2,
    originalBox.y + originalBox.height / 2,
  );
  await page.mouse.down();
  await expect
    .poll(
      async () =>
        (await command({ type: "state" })).annotations?.previewOriginal,
    )
    .toBe(true);
  await expect.poll(targetColor).toBe(originalColor);
  await page.mouse.up();
  await expect
    .poll(
      async () =>
        (await command({ type: "state" })).annotations?.previewOriginal,
    )
    .toBe(false);
  await expect.poll(targetColor).toBe("rgb(255, 0, 0)");
  await page
    .locator(".browser-comment-editor textarea")
    .fill("Revised review comment.");
  await page.getByRole("button", { name: "保存批注", exact: true }).click();
  await expect(pill).toBeVisible();
  await expect(page.getByText("正在批注 · 1")).toBeVisible();
  await page.getByRole("button", { name: "隐藏标记", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await command({ type: "state" })).annotations?.markersVisible,
    )
    .toBe(false);
  await page.getByRole("button", { name: "显示标记", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await command({ type: "state" })).annotations?.markersVisible,
    )
    .toBe(true);
  await page
    .locator(".browser-annotation-toolbar")
    .getByRole("button", { name: "发送", exact: true })
    .click();
  await expect(
    page.getByText("无法发送，请确认已选择模型后重试。"),
  ).toBeVisible();
  await expect(pill).toBeVisible();
  await page.getByRole("button", { name: "丢弃批注", exact: true }).click();
  await page.getByRole("button", { name: "丢弃", exact: true }).click();
  await expect(pill).toHaveCount(0);
  await select();
  await page.locator(".browser-comment-editor textarea").fill("Send fixture");
  await page.getByRole("button", { name: "保存批注", exact: true }).click();
  await expect(page.getByText("正在批注 · 1")).toBeVisible();
  await page.evaluate(async (sessionId) => {
    const module = await import("/src/app/composer-submit-requests.ts");
    window.__annotationSubmitCount = 0;
    module.registerComposerSubmit("default", sessionId, async () => {
      window.__annotationSubmitCount++;
    });
  }, record.id);
  await page
    .locator(".browser-annotation-toolbar")
    .getByRole("button", { name: "发送", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.__annotationSubmitCount))
    .toBe(1);
  await expect(page.getByText("正在批注 · 1")).toHaveCount(0);
  assert.equal(draft.attachments[0].mimeType, "image/png");
  await command({ type: "extension-list" });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, extensionRoot);
  const installed = await command({
    type: "extension-install",
    source: "directory",
  });
  const extension = installed.extensions.find(
    (item) => item.name === "Host extension fixture",
  );
  assert(extension?.loaded);
  await command({ type: "reload" });
  await expect
    .poll(() =>
      app.evaluate(
        ({ webContents }, id) =>
          webContents
            .fromId(id)
            .executeJavaScript(
              "document.documentElement.dataset.extensionFixture",
            ),
        guestId,
      ),
    )
    .toBe("active");
  await page.getByRole("button", { name: "扩展", exact: true }).click();
  await expect(page.locator(".browser-extensions-popover")).toBeVisible();
  await expect(page.locator(".browser-extensions-menu-list")).toContainText(
    "Host extension fixture",
  );
  await expect
    .poll(() =>
      page
        .locator(".browser-extensions-popover")
        .evaluate((node) => Math.round(node.getBoundingClientRect().width)),
    )
    .toBe(240);
  await page.screenshot({ path: join(output, "extensions-dark.png") });
  await page.getByRole("button", { name: "固定到工具栏", exact: true }).click();
  await page.getByRole("button", { name: "管理扩展程序", exact: true }).click();
  await expect(page.locator(".browser-extension-manager")).toBeVisible();
  await page.screenshot({ path: join(output, "extension-manager-dark.png") });
  await command({ type: "extension-enable", id: extension.id, enabled: false });
  await command({ type: "reload" });
  await expect
    .poll(() =>
      app.evaluate(
        ({ webContents }, id) =>
          webContents
            .fromId(id)
            .executeJavaScript(
              "document.documentElement.dataset.extensionFixture ?? ''",
            ),
        guestId,
      ),
    )
    .toBe("");
  const removed = await command({ type: "extension-remove", id: extension.id });
  assert.equal(removed.extensions.length, 0);
  assert.deepEqual(errors, []);
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks: [
          "authorized guest selection",
          "light/dark overlay",
          "source conversation draft with image and context",
          "extension popover and management view",
        ],
        errors,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: host guest annotation editor, theme overlays, draft/image/context staging and extension popover and management view",
  );
} catch (error) {
  await writeFile(join(output, "failure.log"), logs + "\n" + error.stack);
  for (const page of app?.windows() ?? [])
    await page
      .screenshot({ path: join(output, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await app?.close();
  await renderer?.close();
  await new Promise((done) => server.close(done));
}
