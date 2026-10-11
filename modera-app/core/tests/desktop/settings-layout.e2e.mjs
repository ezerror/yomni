import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const data = await mkdtemp(join(tmpdir(), "modera-settings-review-"));
const dir = resolve("artifacts/settings-correction", `final-${Date.now()}`);
await mkdir(dir, { recursive: true });
await writeFile(
  join(data, "tool-approvals.json"),
  JSON.stringify(
    Array.from({ length: 91 }, (_, i) => ({
      id: randomUUID(),
      key: `fixture-${i}`,
      name: [
        "filesystem_create",
        "browser_click",
        "terminal_exec",
        "memory_recall",
        "web_search",
      ][i % 5],
      title: ["创建文件", "点击元素", "执行命令", "召回记忆", "搜索网页"][
        i % 5
      ],
      scope: "project",
      scopeId: `fixture-project-${i}`,
    })),
  ),
);
const app = await electron.launch({
  colorScheme: null,
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    MODERA_TEST_DATA: data,
    ELECTRON_RENDERER_URL: "",
  },
});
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
    return wc ? wc.executeJavaScript(code) : null;
  }, code);
const shot = async (name) => {
  await new Promise((r) => setTimeout(r, 350));
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    const v = w.contentView.children.find(
      (v) =>
        v.webContents?.getURL().includes("settings.html") && v.getVisible(),
    );
    return (await (v ? v.webContents : w.webContents).capturePage())
      .toPNG()
      .toString("base64");
  });
  await writeFile(join(dir, name + ".png"), Buffer.from(png, "base64"));
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  const fixtureId = await page.evaluate(async () => {
    const result = await window.modera.models.saveProfile({
      name: "Model fixture",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      defaultModel: "fixture",
      models: ["fixture"],
      enabled: false,
    });
    return result.id;
  });
  await page.reload();
  await page.evaluate(async () => {
    const p = (await window.modera.projects.list()).activeId;
    for (const id of [
      "modera.browser",
      "modera.websearch",
      "modera.memory",
      "modera.terminal",
    ]) {
      const ticket = await window.modera.plugins.prepareEnable(id, p, true);
      await window.modera.plugins.setEnabled(id, p, true, ticket.value.token);
    }
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const nav = async (name) => {
    await page
      .locator(".settings-nav")
      .getByRole("button", { name, exact: true })
      .click();
    await expect(
      page.locator('.settings-nav button[aria-current="page"]'),
    ).toHaveText(name);
  };

  for (const mode of ["light", "dark"]) {
    await nav("主题设置");
    await page.locator(`.theme-mode-options button:has(.${mode})`).click();
    await expect(
      page.locator(`.theme-mode-options button:has(.${mode})`),
    ).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource))
      .toBe(mode);
    expect(
      await page
        .locator(".preference-row .settings-select-trigger")
        .first()
        .evaluate((e) => e.getBoundingClientRect().width),
    ).toBeLessThanOrEqual(160);
    await shot(mode + "-theme");
    await nav("通用设置");
    expect(
      await page
        .locator(".general-settings .settings-select-trigger")
        .first()
        .evaluate((e) => e.getBoundingClientRect().width),
    ).toBeLessThanOrEqual(116);
    expect(
      await page
        .locator(".general-settings .settings-card")
        .first()
        .evaluate((e) => getComputedStyle(e).backgroundColor),
    ).toBe(
      mode === "light" ? "rgba(255, 255, 255, 0.72)" : "rgba(24, 26, 30, 0.76)",
    );
    await shot(mode + "-general");
    await page.locator(".approval-entry").click();
    await expect(page.locator(".approval-detail-row")).toHaveCount(
      mode === "light" ? 91 : 90,
    );
    const rects = await page.locator(".approval-group").evaluateAll((es) =>
      es.map((e) => ({
        height: e.getBoundingClientRect().height,
        summary: e.querySelector("summary").getBoundingClientRect().height,
      })),
    );
    expect(rects.every((r) => r.height > r.summary && r.summary >= 40)).toBe(
      true,
    );
    await shot(mode + "-approvals");
    if (mode === "light") {
      await page.locator(".approval-detail-row button").first().click();
      await expect(page.locator(".approval-detail-row")).toHaveCount(90);
    }
    await page.keyboard.press("Escape");
    await expect(page.locator(".approval-dialog")).not.toBeVisible();
    await nav("模型");
    await page.locator(".settings-heading .action-button").click();
    await expect(page.locator(".api-editor")).toBeVisible();
    const widths = await page
      .locator(
        '.api-editor-body > label > input:not([type="checkbox"]), .api-editor-body > label > .settings-select',
      )
      .evaluateAll((es) => es.map((e) => e.getBoundingClientRect().width));
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(2);
    await shot(mode + "-api-editor");
    const protocol = page
      .locator(".api-editor .settings-select-trigger")
      .first();
    await protocol.click();
    await expect(
      page.locator(".settings-select-menu:popover-open"),
    ).toBeVisible();
    await shot(mode + "-api-menu");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(protocol).toContainText("Anthropic");
    expect(
      await page
        .locator('.api-editor input[type="checkbox"]')
        .evaluate((e) => e.getBoundingClientRect().width),
    ).toBeLessThan(25);
    await protocol.click();
    await expect(
      page.locator(".settings-select-menu:popover-open"),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".api-editor")).toBeVisible();
    await expect(page.locator(".settings-select-menu")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await nav("插件");
    await shot(mode + "-plugins");
    for (const [label, key] of [
      ["浏览器设置", "browser"],
      ["代理和搜索引擎", "search"],
      ["记忆设置", "memory"],
      ["终端设置", "terminal"],
    ]) {
      await nav(label);
      await expect
        .poll(() => guest('document.querySelector(".df-settings")?.innerText'))
        .toContain(label);
      await guest("window.scrollTo(0,0)");
      expect(
        await guest(`matchMedia('(prefers-color-scheme: dark)').matches`),
      ).toBe(mode === "dark");
      if (key === "search") {
        await guest(
          `[...document.querySelectorAll('button')].find(b=>b.textContent.includes('检测可用浏览器')).click()`,
        );
        await expect
          .poll(() =>
            guest(
              'document.querySelectorAll(".search-browser-results .df-list-row").length',
            ),
          )
          .toBeGreaterThan(0);
      }
      expect(
        await guest(
          `[...document.querySelectorAll('button')].some(b=>/^保存(?:设置)?$/.test(b.textContent.trim()))`,
        ),
      ).toBe(false);
      if (key === "search") {
        expect(
          await guest(
            `getComputedStyle(document.querySelector('.search-settings-grid')).gridTemplateColumns.split(' ').length`,
          ),
        ).toBe(2);
        expect(
          await guest(
            `!!document.querySelector('.search-browser-results svg')`,
          ),
        ).toBe(true);
      }
      await shot(mode + "-" + key);
      if (key === "memory") {
        await guest(
          'document.querySelector(".memory-advanced").open=true;document.querySelector(".memory-advanced").scrollIntoView()',
        );
        await shot(mode + "-memory-advanced");
      }
      const overflow = await guest(
        "document.documentElement.scrollWidth>innerWidth",
      );
      expect(overflow).toBe(false);
    }
  }
  // Existing API profiles save edits without changing their enabled state.
  await nav("模型");
  await page
    .locator(".api-profile-card")
    .filter({ hasText: "Model fixture" })
    .locator(".api-more-trigger")
    .click();
  await page.locator(".api-more-menu button").first().click();
  const apiName = page.locator(".api-editor-body > label > input").first();
  await expect(apiName).toBeEnabled();
  await shot("dark-api-edit");
  await apiName.fill("Saved service");
  await page.locator(".api-editor button[type=submit]").click();
  await expect(page.locator(".api-editor")).toHaveCount(0);
  expect(
    await page.evaluate(async (id) => {
      const p = (await window.modera.models.listProfiles()).find(
        (p) => p.id === id,
      );
      return { name: p.name, enabled: p.enabled };
    }, fixtureId),
  ).toEqual({ name: "Saved service", enabled: false });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1000, 760),
  );
  for (const [label, key] of [
    ["浏览器设置", "browser"],
    ["代理和搜索引擎", "search"],
    ["记忆设置", "memory"],
  ]) {
    await nav(label);
    await expect
      .poll(() => guest('document.querySelector(".df-settings")?.innerText'))
      .toContain(label);
    await guest("window.scrollTo(0,0)");
    await shot("narrow-" + key);
    expect(await guest("document.documentElement.scrollWidth>innerWidth")).toBe(
      false,
    );
  }
  // Verify scope isolation and real persistence using the UI, without model calls.
  await nav("记忆设置");
  await expect
    .poll(() =>
      guest('document.querySelectorAll(".memory-settings-option").length'),
    )
    .toBe(5);
  const choose = async (label, value) =>
    guest(
      `(()=>{const e=document.querySelector('select[aria-label="${label}"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,'${value}');e.dispatchEvent(new Event('change',{bubbles:true}));})()`,
    );
  const clickGuest = async (text) =>
    guest(
      `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='${text}'||b.querySelector('strong')?.textContent==='${text}').click()`,
    );
  await clickGuest("全局");
  await choose("召回全局记忆", "false");
  await expect
    .poll(() =>
      guest(
        "document.querySelector('.memory-learning-panel [role=status]')?.textContent",
      ),
    )
    .toContain("已保存");
  await expect
    .poll(() =>
      guest(
        `window.moderaPlugin.settings.read('global').then(c=>c.values.useGlobal)`,
      ),
    )
    .toBe(false);
  await clickGuest("当前项目");
  await expect
    .poll(() =>
      guest(
        `document.querySelector('select[aria-label="召回全局记忆"]')?.selectedOptions[0]?.textContent`,
      ),
    )
    .toContain("继承全局 (关闭)");
  await choose("召回全局记忆", "true");
  await expect
    .poll(() =>
      guest(
        "document.querySelector('.memory-learning-panel [role=status]')?.textContent",
      ),
    )
    .toContain("已保存");
  await expect
    .poll(() =>
      guest(
        `window.moderaPlugin.settings.read('project').then(c=>c.values.useGlobal)`,
      ),
    )
    .toBe(true);
  expect(
    await guest(
      `window.moderaPlugin.settings.read('global').then(c=>c.values.useGlobal)`,
    ),
  ).toBe(false);
  await choose("召回项目记忆", "false");
  await clickGuest("全局");
  await expect
    .poll(() =>
      guest(
        `document.querySelector('select[aria-label="召回项目记忆"]')?.value`,
      ),
    )
    .toBe("inherit");
  expect(
    await guest(
      `window.moderaPlugin.settings.read('project').then(c=>c.values.useProject)`,
    ),
  ).toBe(false);
  await clickGuest("全局");
  await expect
    .poll(() =>
      guest(
        `document.querySelector('select[aria-label="召回全局记忆"]')?.value`,
      ),
    )
    .toBe("false");
  await clickGuest("当前项目");
  await expect
    .poll(() =>
      guest(
        `document.querySelector('select[aria-label="召回全局记忆"]')?.value`,
      ),
    )
    .toBe("true");
  await nav("浏览器设置");
  await expect
    .poll(() => guest('!!document.querySelector("input[aria-label=起始页]")'))
    .toBe(true);
  await guest(
    `(()=>{const e=document.querySelector('input[aria-label="起始页"]');e.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'https://example.com');e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await guest(`document.querySelector('input[aria-label="起始页"]').blur()`);
  await expect
    .poll(() =>
      guest(
        `window.moderaPlugin.settings.read('global').then(c=>c.values.startPage)`,
      ),
    )
    .toBe("https://example.com");
  const inputGuest = async (selector, value) =>
    guest(
      `(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
  await nav("代理和搜索引擎");
  await expect
    .poll(() =>
      guest(`!!document.querySelector('.search-compact-fields input')`),
    )
    .toBe(true);
  await inputGuest(".search-compact-fields input", "45");
  await guest(
    `(()=>{const e=document.querySelector('.search-compact-fields select');e.value='duckduckgo';e.dispatchEvent(new Event('change',{bubbles:true}));})()`,
  );
  await expect
    .poll(() =>
      guest(
        `window.moderaPlugin.settings.read('global').then(c=>({timeout:c.values.timeoutSeconds,engine:c.values.searchEngine}))`,
      ),
    )
    .toEqual({ timeout: 45, engine: "duckduckgo" });
  await inputGuest(".search-compact-fields input", "1");
  await expect
    .poll(() => guest(`document.querySelector('[role=alert]')?.textContent`))
    .toBeTruthy();
  expect(
    await guest(
      `window.moderaPlugin.settings.read('global').then(c=>c.values.timeoutSeconds)`,
    ),
  ).toBe(45);
  await inputGuest(".search-compact-fields input", "25");
  await expect
    .poll(() =>
      guest(
        `window.moderaPlugin.settings.read('global').then(c=>c.values.timeoutSeconds)`,
      ),
    )
    .toBe(25);
  await expect
    .poll(() => guest(`!!document.querySelector('[role=alert]')`))
    .toBe(false);
  await nav("终端设置");
  await expect
    .poll(() => guest(`!!document.querySelector('input[type=number]')`))
    .toBe(true);
  await inputGuest("input[type=number]", "17");
  await expect
    .poll(() =>
      guest(
        `window.moderaPlugin.settings.read('global').then(c=>c.values.fontSize)`,
      ),
    )
    .toBe(17);
  await nav("浏览器设置");
  await nav("终端设置");
  await expect
    .poll(() => guest(`document.querySelector('input[type=number]')?.value`))
    .toBe("17");
  console.log(
    "PASS: 91 approvals, revoke, modal closing, all settings in light/dark, narrow plugin pages, browser detection, dropdown keyboard/modal behavior, model explicit save and disabled-state preservation, memory scope isolation, browser/search/terminal autosave, validation failure and recovery.",
    dir,
  );
} catch (error) {
  await writeFile(join(dir, "failure.txt"), String(error));
  await shot("failure").catch(() => {});
  console.error(error);
  throw error;
} finally {
  await app.close();
}
