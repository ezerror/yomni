import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-plugin-settings-codex-"));
const artifacts = resolve(
  "artifacts/desktop",
  `settings-special-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: await prepareBundledPlugins(
    undefined,
    join(data, "test-packages"),
  ),
  ELECTRON_RENDERER_URL: "",
};
env.MODERA_TRUSTED_CORE_PLUGINS_DIR = env.MODERA_PLUGINS_DIR;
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
        w.getURL().match(/(?:index|settings)\.html/) &&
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
          v.webContents?.getURL().match(/(?:index|settings)\.html/) &&
          v.getVisible(),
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
    for (const id of ["modera.imagegen", "modera.prompt-manager"]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      if (!ticket.ok) throw Error(JSON.stringify(ticket));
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
  };
  await navigate("浏览器设置");
  expect(
    await guest("document.querySelector('.mu-settings-breadcrumbs') === null"),
  ).toBe(true);
  expect(
    await guest(
      "document.querySelector('input[type=url]').getBoundingClientRect().height",
    ),
  ).toBe(32);
  await guest(
    "[...document.querySelectorAll('.mu-form-item')].find(row=>row.textContent.includes('书签')).querySelector('button').click()",
  );
  await expect
    .poll(() => guest("document.querySelector('h1')?.textContent"))
    .toBe("书签管理器");
  await guest("document.querySelector('button[aria-label=返回]').click()");
  await expect
    .poll(() =>
      guest("document.querySelector('.mu-settings-breadcrumbs') === null"),
    )
    .toBe(true);
  await navigate("终端设置");
  expect(
    await guest(
      "document.querySelector('input[type=number]').getBoundingClientRect().height",
    ),
  ).toBe(32);
  expect(
    await guest(
      "document.querySelector('[role=switch]').getBoundingClientRect().width",
    ),
  ).toBe(38);
  await navigate("代理和搜索引擎");
  expect(
    await guest(
      "document.querySelector('textarea').getBoundingClientRect().height",
    ),
  ).toBeGreaterThanOrEqual(84);
  await navigate("图片生成");
  expect(
    await guest("document.querySelector('.mu-settings-codex') !== null"),
  ).toBe(true);
  await expect
    .poll(() => guest("document.querySelectorAll('.mu-form-item').length"))
    .toBe(4);
  await capture("imagegen-light");
  await guest(
    "const el=document.querySelector('[role=combobox]'); el.focus();el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));",
  );
  await expect
    .poll(() => guest("document.querySelectorAll('[role=option]').length"))
    .toBe(2);
  await guest(
    "[...document.querySelectorAll('[role=option]')].find(el=>el.textContent.includes('Codex CLI')).click()",
  );
  await expect
    .poll(() => guest("document.body.innerText.includes('连接状态')"))
    .toBe(true);
  await capture("imagegen-cli");
  await navigate("系统提示词");
  expect(
    await guest("getComputedStyle(document.querySelector('h1')).fontSize"),
  ).toBe("20px");
  await expect
    .poll(() => guest("document.querySelectorAll('.prompt-range').length"))
    .toBeGreaterThan(0);
  await guest(
    "[...document.querySelectorAll('button')].find(el=>el.textContent.includes('纯文本预览')).click()",
  );
  await expect
    .poll(() => guest("document.querySelector('.prompt-final') !== null"))
    .toBe(true);
  await guest(
    "[...document.querySelectorAll('button')].find(el=>el.textContent.includes('返回编辑')).click()",
  );
  await guest(
    "document.querySelector('.prompt-text').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))",
  );
  await expect
    .poll(() =>
      guest("document.querySelector('.prompt-markdown-input') !== null"),
    )
    .toBe(true);
  await guest(
    "(() => { const el=document.querySelector('.prompt-markdown-input'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,el.value+'\\nSettings UI test'); el.dispatchEvent(new Event('input',{bubbles:true})); })()",
  );
  await expect
    .poll(() => guest("document.querySelector('.prompt-save').disabled"))
    .toBe(false);
  await guest("document.querySelector('.prompt-save').click()");
  await expect
    .poll(() => guest("document.querySelector('.prompt-save').disabled"))
    .toBe(true);
  await capture("prompt-light");
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page.getByRole("combobox", { name: "显示模式", exact: true }).click();
  await page.getByRole("option", { name: "深色", exact: true }).click();
  for (const [title, name] of [
    ["图片生成", "imagegen"],
    ["系统提示词", "prompt"],
  ]) {
    await navigate(title);
    await expect
      .poll(() =>
        guest("document.querySelector('.mu-settings-codex')?.dataset.theme"),
      )
      .toBe("dark");
    await capture(`${name}-dark`);
  }
  console.log(
    `PASS: shared controls, browser root navigation, image providers and prompt preview. ${artifacts}`,
  );
} finally {
  await app.close();
}
