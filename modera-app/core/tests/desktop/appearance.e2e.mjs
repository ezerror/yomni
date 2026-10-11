import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { appearancePresets } from "../../../../modera-ui/dist/appearance.js";
const data = await mkdtemp(join(tmpdir(), "modera-appearance-"));
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
  MODERA_PLUGINS_DIR: bundledPluginPath(""),
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env,
});
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await expect
    .poll(async () =>
      page.locator(".workspace").evaluate((node) => {
        const content = node
            .querySelector(".empty-state")
            .getBoundingClientRect(),
          input = node.querySelector(".composer").getBoundingClientRect();
        return Math.max(
          Math.abs(content.left - input.left),
          Math.abs(content.right - input.right),
        );
      }),
    )
    .toBeLessThan(1);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  const previewAnswer = page.getByRole("textbox", {
    name: "补充回答",
    exact: true,
  });
  await previewAnswer.fill("关注科技");
  await page.getByRole("button", { name: "Codex", exact: true }).click();
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((node) =>
          getComputedStyle(node)
            .getPropertyValue("--mu-accent")
            .trim()
            .toLowerCase(),
        ),
    )
    .toBe("#10a37f");
  await expect(page.locator(".desktop-appearance")).toHaveAttribute(
    "data-layout",
    "connected",
  );
  await expect(page.locator(".shell")).toHaveCSS("gap", "0px");
  await expect(page.locator(".desktop-appearance")).toHaveAttribute(
    "data-execution-style",
    "standard",
  );
  await expect(previewAnswer).toHaveValue("关注科技");
  await page.getByRole("button", { name: "提交回答", exact: true }).click();
  await expect(previewAnswer).toBeDisabled();
  await expect(page.getByText("示例结果", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "重置演示数据", exact: true }).click();
  await expect(previewAnswer).toHaveValue("");
  await expect(previewAnswer).toBeEnabled();
  await page.reload();
  await expect(page.locator(".desktop-appearance")).toHaveAttribute(
    "data-layout",
    "connected",
  );
  await expect(page.locator(".desktop-appearance")).toHaveAttribute(
    "data-execution-style",
    "standard",
  );
  await expect(page.locator(".workspace")).toHaveCSS("border-radius", "0px");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page
    .getByLabel("导入配置", { exact: true })
    .setInputFiles({
      name: "theme.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          version: 2,
          mode: "dark",
          accent: "#a855f7",
          appearance: {
            layout: "separated",
            panelGap: 18,
            execution: "standard",
          },
        }),
      ),
    });
  await expect(page.locator(".desktop-appearance")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await expect(page.locator(".desktop-settings-ui")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await expect
    .poll(() =>
      page
        .locator(".desktop-settings-ui")
        .evaluate((node) =>
          getComputedStyle(node)
            .getPropertyValue("--mu-accent")
            .trim()
            .toLowerCase(),
        ),
    )
    .toBe("#a855f7");
  await page.reload();
  await expect(page.locator(".desktop-appearance")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await expect(page.locator(".desktop-appearance")).toHaveAttribute(
    "data-execution-style",
    "standard",
  );
  await expect(page.locator(".shell")).toHaveCSS("gap", "18px");
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((node) =>
          getComputedStyle(node)
            .getPropertyValue("--mu-accent")
            .trim()
            .toLowerCase(),
        ),
    )
    .toBe("#a855f7");
  const screenshots = resolve(
    "../artifacts/ui-migration-review/desktop-layouts",
  );
  await mkdir(screenshots, { recursive: true });
  for (const [preset, appearance] of Object.entries(appearancePresets))
    for (const mode of ["light", "dark"])
      for (const execution of ["standard"]) {
        await page.getByRole("button", { name: "设置", exact: true }).click();
        await page
          .getByRole("button", { name: "主题设置", exact: true })
          .click();
        await page
          .getByLabel("导入配置", { exact: true })
          .setInputFiles({
            name: "matrix.json",
            mimeType: "application/json",
            buffer: Buffer.from(
              JSON.stringify({
                version: 2,
                mode,
                accent: "#3978f6",
                appearance: { ...appearance, execution },
              }),
            ),
          });
        await expect(page.locator(".desktop-appearance")).toHaveAttribute(
          "data-execution-style",
          execution,
        );
        await expect(page.locator(".desktop-appearance")).toHaveAttribute(
          "data-theme",
          mode,
        );
        await page.reload();
        await expect(page.locator(".desktop-appearance")).toHaveAttribute(
          "data-execution-style",
          execution,
        );
        await expect(page.locator(".desktop-appearance")).toHaveAttribute(
          "data-theme",
          mode,
        );
        await expect
          .poll(() =>
            page.locator(".mu-chat-app-sidebar").evaluate((node) => {
              const sample = document.createElement("span");
              sample.style.background = "var(--mu-page)";
              node.append(sample);
              const expected = getComputedStyle(sample).backgroundColor;
              sample.remove();
              return getComputedStyle(node).backgroundColor === expected;
            }),
          )
          .toBe(true);
        for (const width of [1400, 800]) {
          await app.evaluate(({ BrowserWindow }, width) => {
            const window = BrowserWindow.getAllWindows()[0];
            window.setMinimumSize(600, 600);
            window.setSize(width, 950);
          }, width);
          await expect
            .poll(() => page.evaluate(() => window.innerWidth))
            .toBe(width);
          await expect
            .poll(() =>
              page.locator(".workspace").evaluate((node) => {
                const content = node
                    .querySelector(".empty-state")
                    .getBoundingClientRect(),
                  input = node
                    .querySelector(".composer")
                    .getBoundingClientRect();
                return Math.max(
                  Math.abs(content.left - input.left),
                  Math.abs(content.right - input.right),
                );
              }),
            )
            .toBeLessThan(1);
          await expect
            .poll(() =>
              page
                .locator(".shell")
                .evaluate((node) => node.scrollWidth - node.clientWidth),
            )
            .toBeLessThan(2);
          await page.screenshot({
            path: join(
              screenshots,
              `${preset}-${mode}-${execution}-${width}.png`,
            ),
          });
        }
      }
  console.log(
    "PASS: 16 desktop layout combinations keep composer alignment without horizontal overflow",
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: desktop presets and complete theme import persist, including nested settings colors, without renderer errors",
  );
  console.log("data", data);
} finally {
  await app.close();
}
