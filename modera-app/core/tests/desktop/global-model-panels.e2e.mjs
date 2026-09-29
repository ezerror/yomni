import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const root = await mkdtemp(join(tmpdir(), "df-global-ui-"));
const items = ["default", "second"].map((id) => ({
  id,
  name: id,
  path: join(root, id),
  source: "local",
}));
for (const item of items) await mkdir(item.path);
await writeFile(
  join(root, "projects.json"),
  JSON.stringify({ activeId: "default", items }),
);
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: root,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(() =>
    window.modera.models.saveProfile({
      name: "Preview",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      apiKey: "test-only",
      defaultModel: "model-a",
      models: ["model-a", "model-b"],
    }),
  );
  await page.reload();
  const trigger = page.locator(".model-menu-trigger");
  await expect(trigger).toContainText("model-a");
  await trigger.click();
  await page.locator(".model-menu-row").first().click();
  await page.getByRole("button", { name: /^model-b ·/ }).click();
  await expect(trigger).toContainText("model-b");
  await trigger.click();
  await page.getByRole("button", { name: /^思考强度/ }).click();
  await page.getByRole("button", { name: "高", exact: true }).click();
  await expect(trigger).toContainText("高");
  await page.getByRole("button", { name: "新对话", exact: true }).click();
  await expect(trigger).toContainText("model-b");
  for (const name of ["second", "default"]) {
    await page
      .locator(".project-list")
      .getByRole("button", { name, exact: true })
      .click();
    await expect(trigger).toContainText("model-b");
  }
  await page.reload();
  await expect(trigger).toContainText("model-b");
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.browser",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.browser",
      null,
      true,
      ticket.value.token,
    );
  });
  const toggle = page.getByRole("button", { name: "切换侧栏", exact: true });
  await toggle.click();
  await expect(toggle).toHaveCount(0);
  await page
    .locator(".panel-launcher button")
    .filter({ hasText: "浏览器" })
    .click();
  await expect(page.locator(".mu-panel-dock-tab")).toHaveCount(1);
  await page.getByRole("button", { name: "新建面板", exact: true }).click();
  await page.getByRole("menuitem", { name: "浏览器", exact: true }).click();
  await expect(page.locator(".mu-panel-dock-tab")).toHaveCount(2);
  await expect
    .poll(() =>
      app.evaluate(
        ({ webContents }) =>
          webContents
            .getAllWebContents()
            .filter(
              (w) =>
                w.getURL().startsWith("df-plugin-ui:") &&
                w.getURL().endsWith("index.html"),
            ).length,
      ),
    )
    .toBe(2);
  await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
  await expect(toggle).toBeVisible();
  expect(errors).toEqual([]);
  console.log(
    "PASS: global model survives draft/project/reload; sidebar has one toggle and creates independent browser instances",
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
