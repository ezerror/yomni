import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import assert from "node:assert/strict";
const root = await mkdtemp(join(tmpdir(), "df-panel-layout-")),
  artifacts = resolve("artifacts/desktop/panel-layout");
await mkdir(artifacts, { recursive: true });
const server = createServer((_req, res) =>
  res.end(
    "<html><title>Layout fixture</title><body><h1>Stable browser</h1></body></html>",
  ),
);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: root,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  await page.evaluate(async () => {
    for (const id of ["modera.browser", "modera.websearch"]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
    }
  });
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page
    .locator(".panel-launcher button")
    .filter({ hasText: "浏览器" })
    .click();
  await expect(page.locator(".panel-tab")).toHaveCount(1);
  await expect
    .poll(() =>
      app.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .some(
            (w) =>
              w.getURL().startsWith("df-plugin-ui:") &&
              w.getURL().endsWith("index.html"),
          ),
      ),
    )
    .toBe(true);
  await app.evaluate(async ({ webContents }, url) => {
    const wc = webContents
      .getAllWebContents()
      .find(
        (w) =>
          w.getURL().startsWith("df-plugin-ui:") &&
          w.getURL().endsWith("index.html"),
      );
    await wc.executeJavaScript(
      `window.moderaPlugin.webPreview.command({type:'navigate',url:${JSON.stringify(url)}})`,
    );
  }, url);
  const visible = () =>
    app.evaluate(
      ({ BrowserWindow }, url) =>
        BrowserWindow.getAllWindows()[0].contentView.children.some(
          (v) => v.webContents?.getURL() === url && v.getVisible(),
        ),
      url,
    );
  await expect.poll(visible).toBe(true);
  await app.evaluate(async ({ webContents }, url) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL() === url);
    await wc.executeJavaScript(
      `window.open(${JSON.stringify(url + "popup")},'_blank');void 0`,
      true,
    );
  }, url);
  await expect
    .poll(() =>
      app.evaluate(
        ({ webContents }, url) =>
          webContents
            .getAllWebContents()
            .some((w) => w.getURL() === url + "popup"),
        url,
      ),
    )
    .toBe(true);
  await app.evaluate(async ({ webContents }, url) => {
    await webContents
      .getAllWebContents()
      .find((w) => w.getURL() === url + "popup")
      .loadURL(url);
  }, url);
  await expect.poll(visible).toBe(true);
  const dock = page.locator(".panel-dock"),
    dockBefore = await dock.boundingBox(),
    before = dockBefore.width;
  const separator = await page
    .getByRole("separator", { name: "调整面板宽度" })
    .boundingBox();
  await page.mouse.move(separator.x + separator.width / 2, separator.y + 100);
  await page.mouse.down();
  const initialGuide = await page
    .locator(".panel-layout")
    .evaluate((element) => ({
      left: element.getBoundingClientRect().left,
      position: Number.parseFloat(
        element.style.getPropertyValue("--panel-resize-guide-x"),
      ),
    }));
  assert.ok(
    Math.abs(initialGuide.left + initialGuide.position - dockBefore.x) < 2,
    "resize preview should start at the current separator",
  );
  await expect
    .poll(async () => {
      const guide = await app.evaluate(({ BrowserWindow }) => {
        const children = BrowserWindow.getAllWindows()[0].contentView.children;
        const guide = children.at(-1);
        if (!guide) return null;
        return guide.webContents
          .executeJavaScript(
            "document.body.hasAttribute('data-modera-resize-guide')",
          )
          .then((loaded) => ({
            loaded,
            visible: guide.getVisible(),
            ...guide.getBounds(),
          }))
          .catch(() => null);
      });
      return Boolean(
        guide?.loaded &&
        guide.visible &&
        guide.width === 16 &&
        Math.abs(guide.x + guide.width / 2 - dockBefore.x) < 2,
      );
    })
    .toBe(true);
  await page.mouse.move(separator.x - 140, separator.y + 100, { steps: 8 });
  assert.ok(
    Math.abs((await dock.boundingBox()).width - before) < 2,
    "native panel width should stay stable during resize preview",
  );
  assert.notEqual(
    await page
      .locator(".panel-layout")
      .evaluate((element) =>
        element.style.getPropertyValue("--panel-resize-guide-x"),
      ),
    "",
    "resize preview should expose a guide position",
  );
  await page.mouse.up();
  assert.equal(
    await page
      .locator(".panel-layout")
      .evaluate((element) =>
        element.style.getPropertyValue("--panel-resize-guide-x"),
      ),
    "",
    "resize preview guide should be cleared after commit",
  );
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => {
        const guide =
          BrowserWindow.getAllWindows()[0].contentView.children.at(-1);
        return guide?.getBounds().width === 16 && guide.getVisible();
      }),
    )
    .toBe(false);
  await expect
    .poll(async () => (await dock.boundingBox()).width)
    .toBeGreaterThan(before + 100);
  await expect.poll(visible).toBe(true);
  const resized = (await dock.boundingBox()).width;
  await page.getByRole("button", { name: "展开侧栏", exact: true }).click();
  await expect(page.locator(".panel-primary")).toBeHidden();
  await expect
    .poll(async () => (await dock.boundingBox()).width)
    .toBeGreaterThan(resized + 100);
  await expect.poll(visible).toBe(true);
  await page.screenshot({ path: join(artifacts, "expanded.png") });
  await page.getByRole("button", { name: "还原侧栏", exact: true }).click();
  await expect(page.locator(".panel-primary")).toBeVisible();
  await expect
    .poll(async () => Math.abs((await dock.boundingBox()).width - resized))
    .toBeLessThan(2);
  await page.evaluate(() => {
    const filler = document.createElement("div");
    filler.style.height = "4000px";
    document.querySelector(".messages").append(filler);
  });
  await expect.poll(visible).toBe(true);
  await app.evaluate(({ BrowserWindow }, url) => {
    globalThis.__hiddenTransitions = 0;
    for (const view of BrowserWindow.getAllWindows()[0].contentView.children) {
      if (view.webContents?.getURL() !== url) continue;
      const original = view.setVisible.bind(view);
      view.setVisible = (value) => {
        if (!value && view.getVisible()) globalThis.__hiddenTransitions++;
        original(value);
      };
    }
  }, url);
  await page.evaluate(async () => {
    const messages = document.querySelector(".messages");
    for (let i = 1; i <= 20; i++) {
      messages.scrollTop = i * 80;
      await new Promise((r) => requestAnimationFrame(r));
    }
  });
  expect(await app.evaluate(() => globalThis.__hiddenTransitions)).toBe(0);
  // Actual overlays must still hide the native guest.
  await page.evaluate(() => {
    const overlay = document.createElement("div");
    overlay.id = "fixture-dialog";
    overlay.setAttribute("role", "dialog");
    Object.assign(overlay.style, {
      position: "fixed",
      inset: "0",
      zIndex: "999",
      background: "white",
    });
    document.body.append(overlay);
  });
  await expect.poll(visible).toBe(false);
  await page.evaluate(() => document.getElementById("fixture-dialog").remove());
  await expect.poll(visible).toBe(true);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1800, 1000),
  );
  const metrics = {};
  for (const title of ["通用设置", "模型", "插件"]) {
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: title, exact: true })
      .click();
    metrics[title] = await page
      .locator(".settings-content h1")
      .evaluate((e) => {
        const content = document
            .querySelector(".settings-content")
            .getBoundingClientRect(),
          r = e.getBoundingClientRect(),
          style = getComputedStyle(e);
        return {
          left: r.left - content.left,
          top: r.top - content.top,
          size: style.fontSize,
        };
      });
    await page.screenshot({
      path: join(
        artifacts,
        title === "插件"
          ? "built-in-plugins.png"
          : title === "通用设置"
            ? "general.png"
            : "api.png",
      ),
    });
  }
  for (const title of ["浏览器设置", "代理和搜索引擎"]) {
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: title, exact: true })
      .click();
    const read = () =>
      app.evaluate(async ({ BrowserWindow }) => {
        const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
          (v) =>
            v.webContents?.getURL().includes("settings.html") && v.getVisible(),
        );
        if (!view) return null;
        return view.webContents.executeJavaScript(
          `(()=>{const h=document.querySelector('h2');if(!h)return null;const r=h.getBoundingClientRect();return {text:document.body.innerText,left:r.left,top:r.top,size:getComputedStyle(h).fontSize}})()`,
        );
      });
    await expect.poll(async () => (await read())?.text).toContain(title);
    const result = await read();
    expect(result.text).not.toContain("Loading");
    metrics[title] = { left: result.left, top: result.top, size: result.size };
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
        (v) =>
          v.webContents?.getURL().includes("settings.html") && v.getVisible(),
      );
      await view.webContents.executeJavaScript(
        "new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))",
      );
      return (await view.webContents.capturePage()).toPNG().toString("base64");
    });
    await writeFile(
      join(artifacts, title === "浏览器设置" ? "browser.png" : "search.png"),
      Buffer.from(png, "base64"),
    );
  }
  const cached = await app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .filter((w) => w.getURL().includes("settings.html"))
      .map((w) => w.id)
      .sort(),
  );
  for (const title of [
    "通用设置",
    "浏览器设置",
    "代理和搜索引擎",
    "浏览器设置",
  ]) {
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: title, exact: true })
      .click();
  }
  expect(
    await app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .filter((w) => w.getURL().includes("settings.html"))
        .map((w) => w.id)
        .sort(),
    ),
  ).toEqual(cached);
  for (const m of Object.values(metrics)) {
    expect(Math.abs(m.left - metrics["通用设置"].left)).toBeLessThan(2);
    expect(m.top).toBe(metrics["通用设置"].top);
    expect(m.size).toBe(metrics["通用设置"].size);
  }
  console.log(
    "PASS: native drag, expand/restore, no visibility toggles on chat scroll, overlay protection, shared settings geometry",
    metrics,
  );
} finally {
  await app?.close();
  server.close();
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}
