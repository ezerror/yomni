import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-plugin-settings-codex-"));
const artifacts = resolve(
  "artifacts/desktop",
  `plugin-settings-codex-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env,
});
app.process().stderr?.on("data", (chunk) => console.error(String(chunk)));
const guest = (code) =>
  app.evaluate(async ({ webContents, BrowserWindow }, code) => {
    const wc = webContents.getAllWebContents().find(
      (w) =>
        w.getURL().includes("settings.html") &&
        BrowserWindow.getAllWindows()
          .flatMap((w) => w.contentView.children)
          .some((v) => v.webContents === w && v.getVisible()),
    );
    return wc ? wc.executeJavaScript(code) : null;
  }, code);
const capture = async (name) => {
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()
      .flatMap((w) => w.contentView.children)
      .find(
        (v) =>
          v.webContents?.getURL().includes("settings.html") && v.getVisible(),
      );
    return view
      ? (await view.webContents.capturePage()).toPNG().toString("base64")
      : null;
  });
  if (png)
    await writeFile(join(artifacts, `${name}.png`), Buffer.from(png, "base64"));
};
try {
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(async () => {
    for (const id of [
      "modera.browser",
      "modera.terminal",
      "modera.websearch",
    ]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      if (!ticket.ok) throw Error(`Cannot enable ${id}`);
      await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
    }
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const navigate = async (name) => {
    await page.getByRole("button", { name, exact: true }).click();
    await expect
      .poll(() => guest("document.querySelector('h1')?.textContent"))
      .toBe(name);
    await expect
      .poll(() =>
        guest("!!document.querySelector('.mu-settings-codex .mu-form-item')"),
      )
      .toBe(true);
  };
  const editInput = async (label, value) => {
    await guest(
      `(() => { const el=[...document.querySelectorAll('input')].find(el=>el.getAttribute('aria-label')===${JSON.stringify(label)} || document.querySelector('label[for="'+el.id+'"]')?.textContent===${JSON.stringify(label)}); if(!el)throw Error('Input missing'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)}); el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); el.dispatchEvent(new FocusEvent('focusout',{bubbles:true})); })()`,
    );
  };
  const config = (id) =>
    page.evaluate(
      async (id) => (await window.modera.plugins.config(id, null)).value.values,
      id,
    );
  const selectOption = async (label, option) => {
    await guest(
      `(() => { const el=[...document.querySelectorAll('[role=combobox]')].find(el=>el.getAttribute('aria-label')===${JSON.stringify(label)}); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); })()`,
    );
    await expect
      .poll(() =>
        guest(
          `!![...document.querySelectorAll('[role=option]')].find(el=>el.textContent.includes(${JSON.stringify(option)}))`,
        ),
      )
      .toBe(true);
    await guest(
      `[...document.querySelectorAll('[role=option]')].find(el=>el.textContent.includes(${JSON.stringify(option)})).click()`,
    );
  };
  await navigate("浏览器设置");
  expect(
    await guest(
      "document.querySelectorAll('.mu-settings-summary,.browser-data-grid').length",
    ),
  ).toBe(0);
  await editInput("起始页", "https://example.com/settings-fixture");
  await expect
    .poll(async () => (await config("modera.browser")).startPage)
    .toBe("https://example.com/settings-fixture");
  await capture("browser-light");
  await navigate("终端设置");
  await selectOption("运行位置", "Windows Subsystem for Linux");
  await expect
    .poll(async () => (await config("modera.terminal")).agentEnvironment)
    .toBe("wsl");
  await expect
    .poll(() => guest("document.body.innerText.includes('WSL 发行版')"))
    .toBe(true);
  await selectOption("运行位置", "Windows 原生");
  await expect
    .poll(async () => (await config("modera.terminal")).agentEnvironment)
    .toBe("windows-native");
  await editInput("字号", "15");
  await expect
    .poll(async () => (await config("modera.terminal")).fontSize)
    .toBe(15);
  await capture("terminal-light");
  await navigate("代理和搜索引擎");
  expect(
    await guest(
      "document.body.innerText.includes('搜索诊断') || document.body.innerText.includes('控制网络出口、默认搜索来源和等待时间。')",
    ),
  ).toBe(false);
  expect(
    await guest(
      "getComputedStyle(document.querySelector('.search-blocked-hosts')).flexDirection",
    ),
  ).toBe("row");
  await selectOption("搜索引擎", "DuckDuckGo");
  await expect
    .poll(async () => (await config("modera.websearch")).searchEngine)
    .toBe("duckduckgo");
  await guest("document.querySelector('[role=switch]').click()");
  await expect
    .poll(async () => (await config("modera.websearch")).proxyEnabled)
    .toBe(true);
  await editInput("代理地址", "http://127.0.0.1:9");
  await expect
    .poll(async () => (await config("modera.websearch")).proxyUrl)
    .toBe("http://127.0.0.1:9");
  await editInput("搜索超时（秒）", "24");
  await expect
    .poll(async () => (await config("modera.websearch")).timeoutSeconds)
    .toBe(24);
  await capture("search-light");
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page.getByRole("combobox", { name: "显示模式", exact: true }).click();
  await page.getByRole("option", { name: "深色", exact: true }).click();
  for (const [name, stem] of [
    ["浏览器设置", "browser"],
    ["终端设置", "terminal"],
    ["代理和搜索引擎", "search"],
  ]) {
    await navigate(name);
    await expect
      .poll(() =>
        guest("document.querySelector('.mu-settings-codex')?.dataset.theme"),
      )
      .toBe("dark");
    expect(
      await guest(
        "getComputedStyle(document.querySelector('.mu-settings-panel')).boxShadow",
      ),
    ).toBe("none");

    await expect
      .poll(() =>
        guest(
          "getComputedStyle(document.querySelector('input:not([type=checkbox])')).backgroundColor",
        ),
      )
      .toMatch(/^color\(srgb/);
    await capture(`${stem}-dark`);
  }
  await navigate("浏览器设置");
  expect(await guest("document.querySelector('input[type=url]')?.value")).toBe(
    "https://example.com/settings-fixture",
  );
  await guest(
    "[...document.querySelectorAll('.mu-form-item')].find(row=>row.textContent.includes('书签')).querySelector('button').click()",
  );
  await expect
    .poll(() => guest("document.querySelector('h1')?.textContent"))
    .toBe("书签管理器");
  for (const [button, title] of [
    ["密码", "密码管理器"],
    ["浏览历史", "浏览历史"],
    ["Cookie", "Cookie 导入"],
  ]) {
    await guest("document.querySelector('button[aria-label=返回]').click()");
    await expect
      .poll(() => guest("document.querySelector('h1')?.textContent"))
      .toBe("浏览器设置");
    expect(
      await guest(
        "document.querySelector('.mu-settings-breadcrumbs') === null",
      ),
    ).toBe(true);
    await guest(
      `[...document.querySelectorAll('.mu-form-item')].find(row=>row.textContent.includes(${JSON.stringify(button)})).querySelector('button').click()`,
    );
    await expect
      .poll(() => guest("document.querySelector('h1')?.textContent"))
      .toBe(title);
    expect(
      await guest(
        "document.querySelector('.mu-settings-breadcrumbs')?.textContent",
      ),
    ).toContain(title);
  }
  await guest("document.querySelector('[aria-current=page]').scrollIntoView()");
  await expect
    .poll(() =>
      guest(
        "document.querySelector('.mu-settings-breadcrumbs [aria-current=page]')?.textContent",
      ),
    )
    .toBe("Cookie 导入");
  await capture("browser-child-navigation");
  console.log(
    `PASS: three isolated settings pages, autosave, navigation and theme sync. Screenshots: ${artifacts}`,
  );
} catch (error) {
  console.error(
    await app.evaluate(({ webContents, BrowserWindow }) => ({
      urls: webContents.getAllWebContents().map((w) => w.getURL()),
      views: BrowserWindow.getAllWindows().map((w) =>
        w.contentView.children.map((v) => ({
          url: v.webContents?.getURL(),
          visible: v.getVisible(),
        })),
      ),
    })),
  );
  console.error(
    await app.firstWindow().then((p) => p.locator("body").innerText()),
  );
  await app
    .firstWindow()
    .then((p) => p.screenshot({ path: join(artifacts, "host-failure.png") }))
    .catch(() => {});
  await capture("failure").catch(() => {});
  throw error;
} finally {
  await app.close();
}
