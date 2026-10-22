import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
const root = await mkdtemp(join(tmpdir(), "df-browser-manager-"));
const artifacts = resolve("artifacts/desktop/browser-manager");
await mkdir(artifacts, { recursive: true });
const server = createServer((_req, res) =>
  res.end(
    "<html><title>Manager fixture</title><body style='background:#edf4ff;padding:50px'><h1>Browser menu fixture</h1><p>Find this example text.</p></body></html>",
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
      LOCALAPPDATA: root,
      MODERA_TEST_DATA: join(root, "app"),
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  await page.evaluate(async () => {
    const t = await window.modera.plugins.prepareEnable(
      "pal.browser",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "pal.browser",
      null,
      true,
      t.value.token,
    );
  });
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page
    .locator(".panel-launcher button")
    .filter({ hasText: "浏览器" })
    .click();
  const guest = (code) =>
    app.evaluate(async ({ BrowserWindow }, code) => {
      const v = BrowserWindow.getAllWindows()[0].contentView.children.find(
        (v) =>
          v.webContents?.getURL().startsWith("df-plugin-ui:") && v.getVisible(),
      );
      return v ? v.webContents.executeJavaScript(code) : null;
    }, code);
  await expect.poll(() => guest("!!window.palPlugin")).toBe(true);
  await guest(
    `window.palPlugin.webPreview.command({type:'navigate',url:${JSON.stringify(url)}})`,
  );
  await expect
    .poll(() => guest("document.getElementById('url').value"))
    .toBe(url);
  const capture = async (name) => {
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const v = BrowserWindow.getAllWindows()[0].contentView.children.find(
        (v) =>
          v.webContents?.getURL().startsWith("df-plugin-ui:") && v.getVisible(),
      );
      await v.webContents.executeJavaScript(
        "new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))",
      );
      return (await v.webContents.capturePage()).toPNG().toString("base64");
    });
    await writeFile(join(artifacts, name), Buffer.from(png, "base64"));
  };
  await guest("document.getElementById('menu-button').click()");
  await expect
    .poll(() => guest("document.getElementById('browser-menu').hidden"))
    .toBe(false);
  await capture("browser-menu.png");
  await guest(
    "[...document.querySelectorAll('#browser-menu button')].find(b=>b.textContent==='书签管理器').click()",
  );
  await expect
    .poll(() => guest("document.querySelector('h2')?.textContent"))
    .toBe("书签管理器");
  await guest(
    `(async()=>{for(let i=0;i<6;i++)await window.palPlugin.command.execute('pal.browser.data',{operation:'saveBookmark',value:{title:'Example '+i,url:${JSON.stringify(url)}+i,folder:i===0?'Work/Project':'Group reference folder '+i}});document.querySelector('.bm-toolbar button').click()})()`,
  );
  await expect
    .poll(() => guest("document.body.innerText"))
    .toContain("Work/Project");
  await capture("bookmarks.png");
  await guest(
    "[...document.querySelectorAll('.bm-folders button')].find(b=>b.textContent.includes('Work/Project')).click()",
  );
  await expect
    .poll(() => guest("document.querySelectorAll('.bm-table tbody tr').length"))
    .toBe(1);
  await guest("document.querySelector('.bm-crumb button').click()");
  await expect
    .poll(() => guest("document.querySelector('h2')?.textContent"))
    .toBe("浏览器设置");
  await guest(
    "[...document.querySelectorAll('.df-row')].find(e=>e.querySelector('strong')?.textContent==='密码管理器').querySelector('button').click()",
  );
  await expect
    .poll(() => guest("document.querySelector('h2')?.textContent"))
    .toBe("密码管理器");
  await guest(
    `(async()=>{await window.palPlugin.command.execute('pal.browser.data',{operation:'savePassword',value:{origin:${JSON.stringify(url)},username:'fixture-user',password:'fixture-only-secret'}});document.querySelector('.bm-toolbar button').click()})()`,
  );
  await expect
    .poll(() => guest("document.body.innerText"))
    .toContain("fixture-user");
  expect(await guest("document.body.innerText")).not.toContain(
    "fixture-only-secret",
  );
  await capture("passwords.png");
  await guest("document.querySelector('.bm-crumb button').click()");
  await guest(
    "[...document.querySelectorAll('.df-row')].find(e=>e.querySelector('strong')?.textContent==='浏览历史').querySelector('button').click()",
  );
  await expect
    .poll(() => guest("document.body.innerText"))
    .toContain("Manager fixture");
  await capture("history.png");
  await page.locator(".settings-close").click();
  await expect
    .poll(() => guest("!!document.getElementById('menu-button')"))
    .toBe(true);
  // Invalidation refreshes bookmark folders when returning from settings.
  await expect
    .poll(() => guest("document.getElementById('bookmarks').innerText"))
    .toContain("Work");
  await expect
    .poll(() => guest("!!document.querySelector('.bookmark-more')"))
    .toBe(true);
  await guest(
    "[...document.querySelectorAll('#bookmarks button')].find(b=>b.textContent.includes('Work')).click()",
  );
  await expect
    .poll(() => guest("document.getElementById('browser-menu').innerText"))
    .toContain("Project");
  await capture("bookmark-folders.png");
  await guest(
    "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))",
  );
  await guest("document.getElementById('menu-button').click()");
  await expect
    .poll(() => guest("document.getElementById('browser-menu').hidden"))
    .toBe(false);
  await guest(
    "[...document.querySelectorAll('#browser-menu button')].find(b=>b.textContent.includes('导入浏览数据')).click()",
  );
  await expect
    .poll(() => guest("document.querySelector('dialog')?.open"))
    .toBe(true);
  console.log(
    "PASS: browser menu snapshot, settings deep links, bookmark groups and overflow, password masking, recorded history and import route",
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
