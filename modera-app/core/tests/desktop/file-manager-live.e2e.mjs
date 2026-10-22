import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
const data = await mkdtemp(join(tmpdir(), "modera-file-menu-live-"));
await mkdir(join(data, "plugins/file-manager"), { recursive: true });
await cp(
  resolve("../../plugins/pal-file-manager/dist"),
  join(data, "plugins/file-manager/dist"),
  { recursive: true },
);
await Promise.all(
  ["package.json", "pal-manifest.json"].map((file) =>
    cp(
      resolve(`../../plugins/pal-file-manager/${file}`),
      join(data, `plugins/file-manager/${file}`),
    ),
  ),
);
await mkdir(join(data, "project"));
await writeFile(join(data, "project/a.txt"), "fixture");
const now = new Date().toISOString();
const conversation = {
  id: randomUUID(),
  projectId: "default",
  title: "Saved fixture",
  createdAt: now,
  updatedAt: now,
  messages: [
    { id: randomUUID(), role: "user", content: "Fixture", createdAt: now },
  ],
};
await mkdir(join(data, "sessions/conversations"), { recursive: true });
await writeFile(
  join(data, "sessions/conversations", conversation.id + ".json"),
  JSON.stringify(conversation),
);
const { messages, createdAt, ...summary } = conversation;
await writeFile(join(data, "sessions/index.json"), JSON.stringify([summary]));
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
  if (
    await page.evaluate(
      async () => (await window.modera.userAccounts.session()).setupRequired,
    )
  ) {
    await page.evaluate(() =>
      window.modera.userAccounts.setup({
        username: "file-fixture",
        displayName: "File fixture",
        password: "file-fixture-local-only-2026",
      }),
    );
  }
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "pal.file-manager",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "pal.file-manager",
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
    .locator(".conversation-row")
    .filter({ hasText: "Saved fixture" })
    .first()
    .click();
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
      `window.palPlugin.command.execute('pal.file-manager.list', {path:''})`,
    );
    const point = await wc.executeJavaScript(
      `new Promise((resolve,reject)=>{setTimeout(()=>reject(new Error("Missing file row")),5000);const tick=()=>{const row=document.querySelector('.tree-row .mu-menu-trigger');if(!row){setTimeout(tick,100);return;}const r=row.getBoundingClientRect();resolve({x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)});};tick();})`,
    );
    await wc.executeJavaScript(
      "document.querySelector('.tree-row .mu-menu-trigger').click()",
    );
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
} finally {
  await app?.close();
}
