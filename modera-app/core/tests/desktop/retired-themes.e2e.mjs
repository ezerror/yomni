import { _electron as electron, expect } from "@playwright/test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const data = await mkdtemp(join(tmpdir(), "modera-retired-themes-"));
const artifacts = resolve("artifacts/desktop", `retired-themes-${Date.now()}`);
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
try {
  const page = await app.firstWindow();
  const plugins = await page.evaluate(async () =>
    window.modera.plugins.list((await window.modera.projects.list()).activeId),
  );
  for (const id of ["modera.genshin-theme", "modera.starlight-theme"]) {
    expect(plugins.plugins.some((plugin) => plugin.manifest.id === id)).toBe(
      false,
    );
    await page.evaluate((id) => {
      const stored = JSON.parse(localStorage.getItem("modera.theme") || "{}");
      localStorage.setItem(
        "modera.theme",
        JSON.stringify({
          ...stored,
          mode: "light",
          lightThemeId: `plugin:${id}`,
        }),
      );
      window.dispatchEvent(new Event("modera:theme-change"));
    }, id);
    await expect(
      page.getByRole("textbox", { name: "消息", exact: true }),
    ).toBeEditable();
  }
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "幻想冒险主题", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "星灯主题预览", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("combobox", { name: "浅色主题", exact: true }).click();
  await expect(
    page.getByRole("option", { name: /Starlight Theme|Fantasy Adventure/ }),
  ).toHaveCount(0);
  await page.getByRole("option", { name: "Modera", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "浅色主题", exact: true }),
  ).toContainText("Modera");
  await page.screenshot({
    path: join(artifacts, "theme-settings.png"),
    fullPage: true,
  });
  console.log(
    `PASS: retired themes are absent and old selections remain usable; ${artifacts}`,
  );
} finally {
  await app.close();
}
