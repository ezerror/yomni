import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const data = await mkdtemp(join(tmpdir(), "modera-composer-plugin-"));
const plugin = bundledPluginPath("filesystem");
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  let page = await app.firstWindow();
  await expect(page.locator(".composer textarea")).toBeVisible();
  const project = await page.evaluate(async () =>
    (await window.modera.projects.list()).items.find(
      (item) => item.id === "default",
    ),
  );
  await writeFile(
    join(project.path, "composer-reference.txt"),
    "Reference preview fixture",
  );
  await Promise.all(
    Array.from({ length: 55 }, (_, index) =>
      writeFile(
        join(project.path, `paging-${String(index).padStart(2, "0")}.txt`),
        `Page fixture ${index}`,
      ),
    ),
  );
  await app.evaluate(({ dialog }, pluginPath) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [pluginPath],
    });
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  }, plugin);
  await page.evaluate(async () => {
    await window.modera.plugins.importDirectory();
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.filesystem",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.filesystem",
      null,
      true,
      ticket.value.token,
    );
  });
  const input = page.locator(".composer textarea");
  await input.fill("Read @composer-reference suffix");
  await input.press("Home");
  for (let index = 0; index < 24; index++) await input.press("ArrowRight");
  await expect(
    page.getByRole("option", { name: /composer-reference.txt/ }),
  ).toBeVisible();
  await page.screenshot({ path: join(data, "mention-menu.png") });
  await input.press("Enter");
  await expect(page.getByLabel("引用预览")).toContainText(
    "Reference preview fixture",
  );
  await page.getByRole("button", { name: "添加引用", exact: true }).click();
  await expect(input).toHaveValue("Read  suffix");
  await expect(page.locator(".attachment-chip")).toContainText(
    "composer-reference.txt",
  );
  await input.fill("@paging");
  await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(50);
  await page.getByRole("button", { name: "加载更多引用", exact: true }).click();
  await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(55);
  await page.getByRole("option", { name: /paging-54.txt/ }).click();
  await expect(page.getByLabel("引用预览")).toContainText("Page fixture 54");
  await page.getByRole("button", { name: "添加引用", exact: true }).click();
  await expect(page.locator(".attachment-chip")).toHaveCount(2);
  const saved = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("modera.composer.draft.v1:default:new")),
  );
  expect(
    saved.references.every((item) => /^[a-f0-9]{64}$/.test(item.revision)),
  ).toBe(true);
  await app.close();
  app = undefined;
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  page = await app.firstWindow();
  await expect(page.locator(".attachment-chip")).toHaveCount(2);
  await expect(page.locator(".attachment-chip").last()).toContainText(
    "paging-54.txt",
  );
  const restored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("modera.composer.draft.v1:default:new")),
  );
  expect(restored.references).toEqual(saved.references);
  console.log(
    "PASS: real workspace plugin discovery, middle-caret mention, keyboard preview, 55-file pagination, reference and revision restart recovery",
    data,
  );
} finally {
  await app?.close();
}
