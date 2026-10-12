import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";

const data = await mkdtemp(join(tmpdir(), "modera-menu-layers-"));
for (const name of ["file-manager", "browser", "terminal"]) {
  const target = join(data, "plugins", name);
  await mkdir(target, { recursive: true });
  await cp(resolve(`../../plugins/plugin-${name}/dist`), join(target, "dist"), {
    recursive: true,
  });
  await cp(
    resolve(`../../plugins/plugin-${name}/plugin.json`),
    join(target, "plugin.json"),
  );
}
const server = createServer((_request, response) => {
  response.writeHead(200, { "Content-Type": "text/html" });
  response.end(
    '<title>Live layered page</title><input id="draft" value="unsaved text"><p id="tick">0</p><script>setInterval(()=>document.querySelector("#tick").textContent=Number(document.querySelector("#tick").textContent)+1,30)</script>',
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: join(data, "plugins"),
  MODERA_TRUSTED_CORE_PLUGINS_DIR: join(data, "plugins"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  app
    .context()
    .on("page", (p) =>
      p.on("pageerror", (e) => console.error("Guest error", e.message)),
    );
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.waitForFunction(() => !!window.modera);
  await page.evaluate(async () => {
    for (const id of [
      "modera.file-manager",
      "modera.browser",
      "modera.terminal",
    ]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      if (!ticket.ok) throw Error(JSON.stringify(ticket));
      const enabled = await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
      if (!enabled.ok) throw Error(JSON.stringify(enabled));
    }
  });
  const guest = async (predicate) => {
    let found;
    await expect
      .poll(() => {
        found = app.context().pages().find(predicate);
        return !!found;
      })
      .toBe(true);
    return found;
  };
  const overlay = async () => {
    const p = await guest((p) => p.url().endsWith("#panel-menu-overlay"));
    await expect(p.getByRole("menu")).toBeVisible();
    return p;
  };
  const close = async (menu) => {
    await menu.keyboard.press("Escape").catch((error) => {
      if (!menu.isClosed()) throw error;
    });
    await expect.poll(() => menu.isClosed()).toBe(true);
  };
  const views = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].contentView.children.map((view) => ({
        id: view.webContents?.id,
        url: view.webContents?.getURL(),
        visible: view.getVisible(),
      })),
    );
  const exerciseMenu = async (label) => {
    await expect
      .poll(
        async () =>
          (await views()).filter(
            (v) => v.visible && !v.url?.endsWith("#panel-menu-overlay"),
          ).length,
      )
      .toBeGreaterThan(0);
    const before = (await views()).filter(
      (v) => v.visible && !v.url?.endsWith("#panel-menu-overlay"),
    );
    expect(before.length).toBeGreaterThan(0);
    await app.evaluate(
      ({ BrowserWindow }, ids) => {
        for (const view of BrowserWindow.getAllWindows()[0].contentView
          .children) {
          if (!ids.includes(view.webContents?.id)) continue;
          const original = view.setVisible.bind(view);
          view.hiddenByMenu = 0;
          view.setVisible = (visible) => {
            if (!visible) view.hiddenByMenu++;
            original(visible);
          };
        }
      },
      before.map((v) => v.id),
    );
    await page
      .locator(".panel-tab")
      .filter({ hasText: label })
      .last()
      .click({ button: "right" });
    const menu = await overlay();
    expect(
      await menu.evaluate(
        () => getComputedStyle(document.body).backgroundColor,
      ),
    ).toBe("rgba(0, 0, 0, 0)");
    const current = await views();
    const menuIndex = current.findIndex((v) =>
      v.url?.endsWith("#panel-menu-overlay"),
    );
    for (const prior of before) {
      const index = current.findIndex((v) => v.id === prior.id);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(menuIndex);
      expect(current[index].visible).toBe(true);
    }
    await close(menu);
    const after = await app.evaluate(
      ({ BrowserWindow }, ids) =>
        BrowserWindow.getAllWindows()[0]
          .contentView.children.filter((view) =>
            ids.includes(view.webContents?.id),
          )
          .map((view) => ({
            url: view.webContents.getURL(),
            visible: view.getVisible(),
            hidden: view.hiddenByMenu,
          })),
      before.map((v) => v.id),
    );
    expect(after.every((view) => view.visible && view.hidden === 0)).toBe(true);
  };
  const launch = async (label) => {
    await page
      .getByRole("button", { name: /新建面板|New panel/, exact: true })
      .first()
      .click();
    const menu = await overlay();
    await menu
      .getByRole("menuitem", { name: label, exact: true })
      .click()
      .catch((error) => {
        if (!menu.isClosed()) throw error;
      });
    await expect.poll(() => menu.isClosed()).toBe(true);
  };
  await page.locator(".panel-toggle").click();
  await page
    .getByRole("button", { name: /文件管理器|File Manager/ })
    .first()
    .click();
  await guest(
    (p) =>
      p.url().startsWith("df-plugin-ui:") && p.url().endsWith("index.html"),
  );
  await exerciseMenu(/文件管理器|File Manager/);
  await launch(/浏览器|Browser/);
  let browser;
  await expect
    .poll(async () => {
      for (const candidate of app.context().pages())
        if (
          candidate.url().startsWith("df-plugin-ui:") &&
          (await candidate.locator("#url").count())
        ) {
          browser = candidate;
          return true;
        }
      return false;
    })
    .toBe(true);
  await expect
    .poll(() =>
      app.evaluate(
        ({ BrowserWindow }, url) =>
          BrowserWindow.getAllWindows()[0]
            .contentView.children.find(
              (view) => view.webContents?.getURL() === url,
            )
            ?.getVisible(),
        browser.url(),
      ),
    )
    .toBe(true);
  await browser
    .locator("#url")
    .fill(`http://127.0.0.1:${server.address().port}/`);
  await browser.evaluate(async (url) => {
    await window.moderaPlugin.webPreview.command({ type: "navigate", url });
    const r = document.querySelector("#viewport").getBoundingClientRect();
    await window.moderaPlugin.webPreview.layout({
      x: Math.max(0, Math.ceil(r.x)),
      y: Math.max(0, Math.ceil(r.y)),
      width: Math.floor(r.width),
      height: Math.floor(r.height),
      visible: true,
    });
  }, `http://127.0.0.1:${server.address().port}/`);
  const web = await guest((p) => p.url().startsWith("http://127.0.0.1:"));
  await expect(web.locator("#draft")).toHaveValue("unsaved text");
  await web.locator("#draft").fill("keep this live draft");
  const tick = Number(await web.locator("#tick").textContent());
  await exerciseMenu(/浏览器|Browser/);
  await expect(web.locator("#draft")).toHaveValue("keep this live draft");
  expect(Number(await web.locator("#tick").textContent())).toBeGreaterThan(
    tick,
  );
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25),
  );
  await page.waitForTimeout(400); // Let zoom/layout notifications finish before observing menu visibility.
  await exerciseMenu(/浏览器|Browser/);
  await launch(/终端|Terminal/);
  const terminal = await guest((p) => p.url().includes("terminal.html"));
  await expect(terminal.locator(".xterm")).toBeVisible();
  await exerciseMenu(/终端|Terminal/);
  console.log(
    "PASS: file manager, nested browser page, terminal; live content preserved; native layer order and zoom",
  );
} finally {
  await app?.close();
  await new Promise((done) => server.close(done));
}
