import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
const data = await mkdtemp(join(tmpdir(), "df-memory-settings-"));
const artifacts = resolve("artifacts/desktop", `memory-settings-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await page.evaluate(async () => {
    const p = (await window.modera.projects.list()).activeId;
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.memory",
      p,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.memory",
      p,
      true,
      ticket.value.token,
    );
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "记忆设置", exact: true })
    .click();
  const guest = (code) =>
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
      for (let attempt = 0; attempt < 12; attempt++) {
        try {
          return await wc.executeJavaScript(code);
        } catch (error) {
          if (
            !String(error).includes("Frontend request rate exceeded") ||
            attempt === 11
          )
            throw error;
          await new Promise((resolve) => setTimeout(resolve, 120));
        }
      }
    }, code);
  await expect
    .poll(() => guest("document.body.innerText"))
    .toContain("学习与召回");
  expect(
    await guest("document.querySelector('.df-settings > h2').textContent"),
  ).toBe("记忆设置");
  expect(
    await guest(
      "document.querySelector('.df-settings > .df-description').textContent",
    ),
  ).toBe("管理长期记忆、自动学习与召回方式");
  await guest(
    `window.moderaPlugin.settings.action('manage',JSON.stringify({action:'add',scope:'global',text:'桌面设置测试记忆'}))`,
  );
  await expect
    .poll(() => guest("document.body.innerText"))
    .toContain("本地语义召回（实验性）");
  expect(
    await guest(
      "document.querySelector('input[aria-label=\"向量模型\"]').value",
    ),
  ).toBe("embeddinggemma");
  expect(
    await guest(
      "window.moderaPlugin.settings.read('global').then(c=>c.values.semanticRecall)",
    ),
  ).toBe(false);
  const choose = (label, value) =>
    guest(
      `(()=>{const el=document.querySelector('select[aria-label="${label}"]');el.value='${value}';el.dispatchEvent(new Event('change',{bubbles:true}));})()`,
    );
  const click = (label) =>
    guest(
      `[...document.querySelectorAll('button')].find(b=>b.textContent==='${label}').click()`,
    );
  await choose("召回全局记忆", "false");
  await click("保存设置");
  await expect.poll(() => guest("document.body.innerText")).toContain("已保存");
  await expect
    .poll(() =>
      guest(
        "window.moderaPlugin.settings.read('global').then(c=>c.values.useGlobal)",
      ),
    )
    .toBe(false);
  await expect.poll(() => guest("document.body.innerText")).toContain("已保存");
  await click("当前项目");
  await expect
    .poll(() => guest("document.body.innerText"))
    .toContain("未覆盖的选项继承全局设置");
  await expect
    .poll(() =>
      guest(
        "document.querySelector('select[aria-label=\"召回全局记忆\"]').selectedOptions[0].textContent",
      ),
    )
    .toContain("关闭");
  await choose("召回全局记忆", "true");
  await click("保存设置");
  await expect.poll(() => guest("document.body.innerText")).toContain("已保存");
  await expect
    .poll(() =>
      guest(
        "window.moderaPlugin.settings.read('project').then(c=>c.values.useGlobal)",
      ),
    )
    .toBe(true);
  expect(
    await guest(
      "window.moderaPlugin.settings.read('global').then(c=>c.values.useGlobal)",
    ),
  ).toBe(false);
  await click("重新加载");
  await expect
    .poll(() =>
      guest(
        "document.querySelector('select[aria-label=\"召回全局记忆\"]').value",
      ),
    )
    .toBe("true");
  await choose("召回全局记忆", "inherit");
  await click("保存设置");
  await expect.poll(() => guest("document.body.innerText")).toContain("已保存");
  await expect
    .poll(() =>
      guest(
        "window.moderaPlugin.settings.read('project').then(c=>c.values.useGlobal)",
      ),
    )
    .toBe(false);
  await click("全局");
  await expect
    .poll(() => guest("document.body.innerText"))
    .toContain("桌面设置测试记忆");
  expect(
    await guest("document.querySelector('.memory-library').innerText"),
  ).not.toContain("对话顶部");
  await click("添加记忆");
  await guest(
    `(()=>{const el=document.querySelector('textarea[aria-label="记忆内容"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'从设置中新增');el.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await click("保存并记住");
  await expect
    .poll(() => guest("document.querySelector('.memory-library').innerText"))
    .toContain("从设置中新增");
  await click("当前项目");
  await expect
    .poll(() => guest("document.querySelector('.memory-library').innerText"))
    .not.toContain("从设置中新增");
  await click("全局");
  await expect
    .poll(() => guest("document.querySelector('.memory-library').innerText"))
    .toContain("从设置中新增");
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
      (v) =>
        v.webContents?.getURL().includes("settings.html") && v.getVisible(),
    );
    return (await view.webContents.capturePage()).toPNG().toString("base64");
  });
  await writeFile(join(artifacts, "settings.png"), Buffer.from(png, "base64"));
  await guest(
    "document.scrollingElement.scrollTop=document.scrollingElement.scrollHeight",
  );
  const bottom = await app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
      (v) =>
        v.webContents?.getURL().includes("settings.html") && v.getVisible(),
    );
    return (await view.webContents.capturePage()).toPNG().toString("base64");
  });
  await writeFile(
    join(artifacts, "settings-bottom.png"),
    Buffer.from(bottom, "base64"),
  );
  console.log("Memory settings desktop passed", data, artifacts);
} catch (error) {
  if (app) {
    console.error(
      await app.evaluate(async ({ webContents }) =>
        Promise.all(
          webContents.getAllWebContents().map(async (w) => ({
            url: w.getURL(),
            text: await w
              .executeJavaScript("document.body.innerText")
              .catch(() => "unavailable"),
          })),
        ),
      ),
    );
  }
  throw error;
} finally {
  await app?.close();
}
