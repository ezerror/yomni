import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
const root = await mkdtemp(join(tmpdir(), "df-settings-desktop-"));
const data = join(root, "app"),
  local = join(root, "local"),
  profile = join(local, "Google/Chrome/User Data/Default");
const artifacts = resolve("artifacts/desktop/plugin-settings");
await mkdir(artifacts, { recursive: true });
await mkdir(join(profile, "Network"), { recursive: true });
for (const [file, sql] of [
  [
    "Login Data",
    "CREATE TABLE logins (origin_url TEXT, username_value TEXT, password_value BLOB)",
  ],
  [
    "Network/Cookies",
    "CREATE TABLE cookies (host_key TEXT,name TEXT,value TEXT,encrypted_value BLOB,path TEXT,expires_utc INTEGER,is_secure INTEGER,is_httponly INTEGER,samesite INTEGER); INSERT INTO cookies VALUES ('example.com','fixture','fixture-value',X'','/',13411625986029338,1,1,1)",
  ],
]) {
  const db = new DatabaseSync(join(profile, file));
  db.exec(sql);
  db.close();
}
await writeFile(
  join(profile, "Bookmarks"),
  JSON.stringify({
    roots: {
      bookmark_bar: {
        children: [
          {
            type: "url",
            url: "https://example.com/",
            name: "Example bookmark",
          },
        ],
      },
    },
  }),
);
await writeFile(
  join(profile, "Preferences"),
  JSON.stringify({ account_info: [{ email: "fixture@example.com" }] }),
);
const csv = join(root, "passwords.csv");
await writeFile(
  csv,
  "url,username,password\nhttps://example.com,test,fixture-secret",
);
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      LOCALAPPDATA: local,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  await page.evaluate(async () => {
    for (const id of ["pal.browser", "modera.websearch"]) {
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
  await expect(page.locator(".panel-launcher")).toBeVisible();
  await page.screenshot({ path: join(artifacts, "sidebar-launcher.png") });
  await page
    .locator(".panel-launcher button")
    .filter({ hasText: "浏览器" })
    .click();
  await expect(page.locator(".panel-tab")).toHaveCount(1);
  await expect
    .poll(() =>
      app.evaluate(({ webContents, BrowserWindow }) =>
        webContents
          .getAllWebContents()
          .some(
            (w) =>
              w.getURL().startsWith("df-plugin-ui:") &&
              w.getURL().endsWith("/index.html"),
          ),
      ),
    )
    .toBe(true);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "浏览器设置", exact: true })
    .click();
  const guest = async (code) =>
    app.evaluate(async ({ webContents, BrowserWindow }, code) => {
      const wc = webContents
        .getAllWebContents()
        .find(
          (w) =>
            w.getURL().includes("settings.html") &&
            BrowserWindow.getAllWindows()[0].contentView.children.some(
              (v) => v.webContents === w && v.getVisible(),
            ),
        );
      if (!wc) return null;
      return wc.executeJavaScript(code);
    }, code);
  await expect
    .poll(() => guest("document.body.innerText"))
    .toContain("扫描本机浏览器");
  await expect
    .poll(() =>
      app.evaluate(
        ({ webContents }) =>
          webContents
            .getAllWebContents()
            .filter((item) => item.getURL().includes("settings.html")).length,
      ),
    )
    .toBe(1);
  await expect(page.locator(".plugin-settings-scope")).toHaveCount(0);
  await guest(
    "[...document.querySelectorAll('button')].find(b=>b.textContent.includes('扫描本机浏览器')).click()",
  );
  await expect
    .poll(() => guest("document.body.innerText"))
    .toContain("fixture@example.com");
  const modalPng = await app.evaluate(async ({ BrowserWindow }) => {
    const v = BrowserWindow.getAllWindows()[0].contentView.children.find(
      (v) =>
        v.webContents?.getURL().includes("settings.html") && v.getVisible(),
    );
    return (await v.webContents.capturePage()).toPNG().toString("base64");
  });
  await writeFile(
    join(artifacts, "import-dialog.png"),
    Buffer.from(modalPng, "base64"),
  );
  await app.evaluate(async ({ webContents, BrowserWindow }, path) => {
    const wc = webContents
      .getAllWebContents()
      .find(
        (w) =>
          w.getURL().includes("settings.html") &&
          BrowserWindow.getAllWindows()[0].contentView.children.some(
            (v) => v.webContents === w && v.getVisible(),
          ),
      );
    await wc.executeJavaScript(
      `window.palPlugin.command.execute('pal.browser.data',{operation:'importPasswordCsv',value:${JSON.stringify({ path })}})`,
    );
  }, csv);
  // Select cookies as well as bookmarks; the fixture never contains real browser data.
  await guest(
    "[...document.querySelectorAll('.df-check')].find(e=>e.textContent.includes('Cookie')).querySelector('input').click(); document.querySelector('.df-import-dialog .df-check input').click(); [...document.querySelectorAll('button')].find(b=>b.textContent.includes('导入所选')).click()",
  );
  await expect
    .poll(() => guest("document.body.innerText"))
    .toContain("已导入 0 条密码、1 个 Cookie、1 条书签");
  await expect
    .poll(() =>
      guest(
        "window.palPlugin.command.execute('pal.browser.data',{operation:'dataSummary',value:{}}).then(x=>JSON.stringify(x))",
      ),
    )
    .toContain("Example bookmark");
  await expect
    .poll(() => guest("document.body.innerText"))
    .not.toContain("fixture-secret");
  const screenshot = async (name) => {
    const png = await app.evaluate(async ({ webContents, BrowserWindow }) => {
      const wc = webContents
        .getAllWebContents()
        .find(
          (w) =>
            w.getURL().includes("settings.html") &&
            BrowserWindow.getAllWindows()[0].contentView.children.some(
              (v) => v.webContents === w && v.getVisible(),
            ),
        );
      await wc.executeJavaScript(
        "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
      );
      return (await wc.capturePage()).toPNG().toString("base64");
    });
    await writeFile(join(artifacts, name), Buffer.from(png, "base64"));
  };
  await screenshot("browser-settings.png");
  const project = await page.evaluate(async () => {
    const p = (await window.modera.projects.list()).activeId;
    await window.modera.plugins.setEnabled("pal.browser", p, false);
    return p;
  });
  await expect(
    page
      .locator(".settings-nav")
      .getByRole("button", { name: "浏览器设置", exact: true }),
  ).toHaveCount(0);
  await page.evaluate(async (p) => {
    const ticket = await window.modera.plugins.prepareEnable(
      "pal.browser",
      p,
      true,
    );
    await window.modera.plugins.setEnabled(
      "pal.browser",
      p,
      true,
      ticket.value.token,
    );
  }, project);
  await expect(
    page
      .locator(".settings-nav")
      .getByRole("button", { name: "浏览器设置", exact: true }),
  ).toHaveCount(1);
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "代理和搜索引擎", exact: true })
    .click();
  await expect
    .poll(() => guest("document.body.innerText"))
    .toContain("网络与搜索");
  await expect
    .poll(() =>
      app.evaluate(
        ({ webContents }) =>
          webContents
            .getAllWebContents()
            .filter((item) => item.getURL().includes("settings.html")).length,
      ),
    )
    .toBe(1);
  await screenshot("search-settings.png");
  await guest(
    "(async()=>{const s=await window.palPlugin.settings.read('global');await window.palPlugin.settings.save(s.revision,{...s.values,searchEngine:'duckduckgo'},'global')})()",
  );
  await expect
    .poll(() =>
      guest(
        "(async()=> (await window.palPlugin.settings.read('project')).values.searchEngine)()",
      ),
    )
    .toBe("duckduckgo");
  console.log(
    "PASS: frameless settings, profile/bookmark/password/cookie import, global settings, enable linkage and draft sidebar launcher",
  );
} finally {
  await app?.close();
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}
