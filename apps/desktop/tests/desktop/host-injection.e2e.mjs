import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "yomni-host-injection-"));
const app = await electron.launch({
  args: [resolve("tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    YOMNI_TEST_DATA: data,
    YOMNI_PLUGINS_DIR: bundledPluginPath(""),
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await expect(
    page.evaluate(async () => {
      const project = await window.yomni.projects.list();
      return window.yomni.plugins.hostInjection(
        "yomni.glass-theme",
        project.activeId,
      );
    }),
  ).rejects.toThrow();
  await page.evaluate(async () => {
    const project = await window.yomni.projects.list();
    const ticket = await window.yomni.plugins.prepareEnable(
      "yomni.glass-theme",
      true,
    );
    if (!ticket.ok) throw new Error("Failed to prepare host injection grant");
    const enabled = await window.yomni.plugins.setEnabled(
      "yomni.glass-theme",
      true,
      ticket.value.token,
    );
    if (!enabled.ok) throw new Error("Failed to enable host injection");
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  const select = async (name, option) => {
    await page.getByRole("combobox", { name, exact: true }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  await select("浅色主题", "Glass Theme");
  await expect
    .poll(() => page.locator("html").getAttribute("data-yomni-glass"))
    .toBe("on");
  await expect(
    page.locator('style[data-host-injection="yomni.glass-theme"]'),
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
        .locator(".yomni-chat-app-sidebar")
        .first()
        .evaluate((element) => getComputedStyle(element).backdropFilter),
    )
    .toContain("blur");
  await expect
    .poll(() =>
      page
        .locator(".yomni-chat-app-main")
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
  await select("浅色主题", "Yomni");
  await expect
    .poll(() => page.locator("html").getAttribute("data-yomni-glass"))
    .toBeNull();
  await select("浅色主题", "Glass Theme");
  await expect
    .poll(() => page.locator("html").getAttribute("data-yomni-glass"))
    .toBe("on");
  await select("显示模式", "深色");
  await select("深色主题", "Glass Theme");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect
    .poll(() => page.locator("html").getAttribute("data-yomni-glass"))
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
    const ticket = await window.yomni.plugins.prepareEnable("yomni.terminal", true);
    if (!ticket.ok) throw new Error("Failed to prepare preview plugin");
    const enabled = await window.yomni.plugins.setEnabled(
      "yomni.terminal",
      true,
      ticket.value.token,
    );
    if (!enabled.ok) throw new Error("Failed to enable preview plugin");
  });
  await page.getByRole("button", { name: "终端设置" }).click();
  await page.screenshot({ path: join(data, "terminal-after-open.png") });
  await expect
    .poll(async () => {
      const guest = app
        .context()
        .pages()
        .find((candidate) => candidate.url().startsWith("yomni-plugin-ui://"));
      return (
        guest?.evaluate(() =>
          document
            .getElementById("__pal-host-theme")
            ?.textContent?.includes("backdrop-filter"),
        ) ?? false
      );
    })
    .toBe(true);
  await page.evaluate(async () => {
    const project = await window.yomni.projects.list();
    const result = await window.yomni.plugins.setEnabled(
      "yomni.glass-theme",
      false,
    );
    if (!result.ok) throw new Error("Failed to disable host injection");
  });
  await expect
    .poll(() => page.locator("html").getAttribute("data-yomni-glass"))
    .toBeNull();
  await expect(
    page.locator('style[data-host-injection="yomni.glass-theme"]'),
  ).toHaveCount(0);
  console.log("PASS: opt-in host injection loads and fully detaches");
} finally {
  await app.close();
}
