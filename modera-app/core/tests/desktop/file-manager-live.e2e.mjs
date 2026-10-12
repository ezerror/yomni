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
      `({menus:document.querySelectorAll('[role="menu"]').length, opacity:document.querySelector('.mu-menu-popover') ? getComputedStyle(document.querySelector('.mu-menu-popover')).opacity : null})`,
    );
  });
  console.log(JSON.stringify(result));
  expect(result.menus).toBe(1);
  expect(result.opacity).toBe("1");
} finally {
  await app?.close();
}
