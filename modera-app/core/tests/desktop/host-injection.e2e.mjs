import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-host-injection-"));
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    MODERA_TEST_DATA: data,
    MODERA_PLUGINS_DIR: bundledPluginPath(""),
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await expect(
    page.evaluate(async () => {
      const project = await window.modera.projects.list();
      return window.modera.plugins.hostInjection(
        "modera.glass-theme",
        project.activeId,
      );
    }),
  ).rejects.toThrow();
  await page.evaluate(async () => {
    const project = await window.modera.projects.list();
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.glass-theme",
      project.activeId,
      true,
    );
    if (!ticket.ok) throw new Error("Failed to prepare host injection grant");
    const enabled = await window.modera.plugins.setEnabled(
      "modera.glass-theme",
      project.activeId,
      true,
      ticket.value.token,
    );
    if (!enabled.ok) throw new Error("Failed to enable host injection");
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page.locator(".theme-card").filter({ hasText: "Glass Theme" }).click();
  await expect
    .poll(() => page.locator("html").getAttribute("data-modera-glass"))
    .toBe("on");
  await expect(
    page.locator('style[data-host-injection="modera.glass-theme"]'),
  ).toHaveCount(1);
  await expect
    .poll(() =>
      page
        .locator(".settings-nav")
        .evaluate((element) => getComputedStyle(element).backdropFilter),
    )
    .toContain("blur");
  await page.screenshot({ path: join(data, "glass-settings-light.png") });
  await page
    .locator(".desktop-settings-ui")
    .getByRole("button", { name: "返回对话" })
    .click();
  await expect
    .poll(() =>
      page
        .locator(".mu-chat-app-sidebar")
        .first()
        .evaluate((element) => getComputedStyle(element).backdropFilter),
    )
    .toContain("blur");
  await expect
    .poll(() =>
      page
        .locator(".mu-chat-app-main")
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toContain("0.53");
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate(
          (element) => getComputedStyle(element, "::before").backgroundImage,
        ),
    )
    .toContain("radial-gradient");
  await page.screenshot({ path: join(data, "glass-chat-light.png") });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page
    .locator(".theme-card")
    .filter({ hasText: "Modera" })
    .first()
    .click();
  await expect
    .poll(() => page.locator("html").getAttribute("data-modera-glass"))
    .toBeNull();
  await page.locator(".theme-card").filter({ hasText: "Glass Theme" }).click();
  await expect
    .poll(() => page.locator("html").getAttribute("data-modera-glass"))
    .toBe("on");
  await page.locator('.theme-settings-stack [role="tab"]').nth(2).click();
  await page.locator(".theme-card").filter({ hasText: "Glass Theme" }).click();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect
    .poll(() => page.locator("html").getAttribute("data-modera-glass"))
    .toBe("on");
  await expect
    .poll(() =>
      page
        .locator("html")
        .evaluate((element) =>
          getComputedStyle(element).getPropertyValue("--glass-field").trim(),
        ),
    )
    .toBe("#101a2a");
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.starlight-theme",
      null,
      true,
    );
    if (!ticket.ok) throw new Error("Failed to prepare preview plugin");
    const enabled = await window.modera.plugins.setEnabled(
      "modera.starlight-theme",
      null,
      true,
      ticket.value.token,
    );
    if (!enabled.ok) throw new Error("Failed to enable preview plugin");
  });
  await page.getByRole("button", { name: "星灯主题预览" }).click();
  await page.screenshot({ path: join(data, "starlight-after-open.png") });
  await expect
    .poll(async () => {
      const guest = app
        .context()
        .pages()
        .find((candidate) => candidate.url().startsWith("df-plugin-ui://"));
      return (
        guest?.evaluate(() =>
          document
            .getElementById("__modera-host-theme")
            ?.textContent?.includes("backdrop-filter"),
        ) ?? false
      );
    })
    .toBe(true);
  await page.evaluate(async () => {
    const project = await window.modera.projects.list();
    const result = await window.modera.plugins.setEnabled(
      "modera.glass-theme",
      project.activeId,
      false,
    );
    if (!result.ok) throw new Error("Failed to disable host injection");
  });
  await expect
    .poll(() => page.locator("html").getAttribute("data-modera-glass"))
    .toBeNull();
  await expect(
    page.locator('style[data-host-injection="modera.glass-theme"]'),
  ).toHaveCount(0);
  console.log("PASS: opt-in host injection loads and fully detaches");
} finally {
  await app.close();
}
