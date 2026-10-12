import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const data = await mkdtemp(join(tmpdir(), "modera-file-menu-live-"));
await mkdir(join(data, "plugins/file-manager"), { recursive: true });
await cp(
  resolve("../../plugins/plugin-file-manager/dist"),
  join(data, "plugins/file-manager/dist"),
  { recursive: true },
);
await cp(
  resolve("../../plugins/plugin-file-manager/plugin.json"),
  join(data, "plugins/file-manager/plugin.json"),
);
await mkdir(join(data, "project"));
await writeFile(join(data, "project/a.txt"), "fixture");
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "fixture",
        source: "local",
        path: join(data, "project"),
      },
    ],
  }),
);
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: join(data, "plugins"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });

  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.modera);
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.file-manager",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.file-manager",
      null,
      true,
      ticket.value.token,
    );
  });

  await page
    .locator(".project-row")
    .getByRole("button", { name: "fixture", exact: true })
    .first()
    .click();
  await page.locator(".panel-toggle").click();
  await page
    .getByRole("button", { name: /文件管理器|File Manager/ })
    .first()
    .click();
  await expect
    .poll(() =>
      app.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .map((w) => w.getURL())
          .filter(
            (url) => url.includes("plugin") && url.endsWith("index.html"),
          ),
      ),
    )
    .not.toEqual([]);
  const result = await app.evaluate(async ({ webContents }) => {
    const wc = webContents
      .getAllWebContents()
      .find(
        (w) =>
          w.getURL().includes("plugin") && w.getURL().endsWith("index.html"),
      );
    await wc.executeJavaScript(
      `window.moderaPlugin.action('create', JSON.stringify({path:'a.txt',kind:'file'}))`,
    );
    const point = await wc.executeJavaScript(
      `new Promise((resolve,reject)=>{setTimeout(()=>reject(new Error("Missing file row")),5000);const tick=()=>{const row=document.querySelector('.tree-row .mu-menu-trigger');if(!row){setTimeout(tick,100);return;}const r=row.getBoundingClientRect();resolve({x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)});};tick();})`,
    );
    wc.sendInputEvent({ type: "mouseMove", ...point });
    wc.sendInputEvent({
      type: "mouseDown",
      button: "left",
      clickCount: 1,
      ...point,
    });
    wc.sendInputEvent({
      type: "mouseUp",
      button: "left",
      clickCount: 1,
      ...point,
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    return wc.executeJavaScript(
      `({menus:document.querySelectorAll('[role="menu"]').length, visible:(()=>{const el=document.querySelector(".mu-menu-popover");if(!el)return false;const r=el.getBoundingClientRect();return getComputedStyle(el).position==="fixed" && r.top>=0 && r.bottom<=innerHeight && r.right<=innerWidth && r.width>0})(), opacity:document.querySelector('.mu-menu-popover') ? getComputedStyle(document.querySelector('.mu-menu-popover')).opacity : null})`,
    );
  });
  console.log(JSON.stringify(result));
  expect(result.menus).toBe(1);
  expect(result.opacity).toBe("1");
  expect(result.visible).toBe(true);
  const context = await app.evaluate(async ({ webContents }) => {
    const wc = webContents
      .getAllWebContents()
      .find(
        (w) =>
          w.getURL().includes("plugin") && w.getURL().endsWith("index.html"),
      );
    await wc.executeJavaScript(
      `window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));document.querySelector('.tree-row').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:40,clientY:90}));`,
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    return wc.executeJavaScript(
      `(()=>{const menu=document.querySelector('[role="menu"]');const r=menu.getBoundingClientRect();const visible=r.top>=0&&r.bottom<=innerHeight;[...menu.querySelectorAll('button')].find(b=>/重命名|Rename/.test(b.textContent)).click();return {visible,dialog:!!document.querySelector('[role="dialog"]')};})()`,
    );
  });
  expect(context.visible).toBe(true);
  await expect
    .poll(() =>
      app.evaluate(async ({ webContents }) => {
        const wc = webContents
          .getAllWebContents()
          .find(
            (w) =>
              w.getURL().includes("plugin") &&
              w.getURL().endsWith("index.html"),
          );
        return wc.executeJavaScript(
          `!!document.querySelector(' [role="dialog"] '.trim())`,
        );
      }),
    )
    .toBe(true);
  const menuPage = async () => {
    let menu;
    await expect
      .poll(() => {
        menu = app
          .context()
          .pages()
          .find((candidate) => candidate.url().endsWith("#panel-menu-overlay"));
        return !!menu;
      })
      .toBe(true);
    await expect(menu.getByRole("menu")).toBeVisible();
    return menu;
  };
  const assertLiveBelowMenu = async () => {
    const state = await app.evaluate(({ BrowserWindow }) => {
      const children = BrowserWindow.getAllWindows()[0].contentView.children;
      return children.map((view) => ({
        id: view.webContents?.id,
        url: view.webContents?.getURL(),
        visible: view.getVisible(),
      }));
    });
    const overlay = state.find((item) =>
      item.url?.endsWith("#panel-menu-overlay"),
    );
    expect(overlay?.visible).toBe(true);
    const visiblePlugins = state.filter(
      (item) => item.url?.startsWith("df-plugin-ui:") && item.visible,
    );
    expect(visiblePlugins.length).toBeGreaterThan(0);
    expect(state.indexOf(overlay)).toBeGreaterThan(
      Math.max(...visiblePlugins.map((item) => state.indexOf(item))),
    );
    return visiblePlugins.map((item) => item.id);
  };
  await page.locator(".panel-tab").first().click({ button: "right" });
  const menu = await menuPage();
  const ids = await assertLiveBelowMenu();
  await app.evaluate(({ webContents }, ids) => {
    for (const id of ids)
      void webContents
        .fromId(id)
        .executeJavaScript(
          "window.menuLiveTick=0;window.menuLiveTimer=setInterval(()=>window.menuLiveTick++,30)",
        );
  }, ids);
  await expect
    .poll(() =>
      app.evaluate(
        async ({ webContents }, ids) =>
          Promise.all(
            ids.map((id) =>
              webContents.fromId(id).executeJavaScript("window.menuLiveTick"),
            ),
          ),
        ids,
      ),
    )
    .toEqual(ids.map(() => expect.any(Number)));
  await expect
    .poll(() =>
      app.evaluate(
        async ({ webContents }, ids) =>
          (
            await Promise.all(
              ids.map((id) =>
                webContents.fromId(id).executeJavaScript("window.menuLiveTick"),
              ),
            )
          ).every((tick) => tick > 2),
        ids,
      ),
    )
    .toBe(true);
  await menu.keyboard.press("Escape").catch((error) => {
    if (!menu.isClosed()) throw error;
  });
  await expect
    .poll(() =>
      app
        .context()
        .pages()
        .some((p) => p.url().endsWith("#panel-menu-overlay")),
    )
    .toBe(false);
  expect(
    await app.evaluate(
      ({ BrowserWindow }, ids) =>
        BrowserWindow.getAllWindows()[0]
          .contentView.children.filter((view) =>
            ids.includes(view.webContents?.id),
          )
          .every((view) => view.getVisible()),
      ids,
    ),
  ).toBe(true);
  await app.evaluate(
    ({ webContents }, ids) =>
      Promise.all(
        ids.map((id) =>
          webContents
            .fromId(id)
            .executeJavaScript("clearInterval(window.menuLiveTimer)"),
        ),
      ),
    ids,
  );
  await page
    .getByRole("button", { name: /新建面板|New panel/, exact: true })
    .first()
    .click();
  const launcher = await menuPage();
  await assertLiveBelowMenu();
  await launcher.mouse.click(4, 4).catch((error) => {
    if (!launcher.isClosed()) throw error;
  });
  await expect
    .poll(() =>
      app
        .context()
        .pages()
        .some((p) => p.url().endsWith("#panel-menu-overlay")),
    )
    .toBe(false);
  console.log(
    "PASS: shared tab and launcher menus sit above live plugin content; Escape/outside click restore input without hiding content",
  );
} finally {
  await app?.close();
}
