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
        w.getURL().includes("index.html") &&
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
        (v) => v.webContents?.getURL().includes("index.html") && v.getVisible(),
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
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.pets",
      null,
      true,
    );
    if (!ticket.ok)
      throw Error("Cannot enable pets: " + JSON.stringify(ticket));
    await window.modera.plugins.setEnabled(
      "modera.pets",
      null,
      true,
      ticket.value.token,
    );
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.locator(".mu-settings-workspace-topbar")).toHaveCount(0);
  await page.getByRole("button", { name: "通用设置", exact: true }).click();
  for (const text of [
    "适用于所有工作区。",
    "选择何时询问，并管理已记住的授权。",
    "请仅在信任当前任务时使用。",
    "适用于所有工作区的出网请求",
  ])
    await expect(page.getByText(text, { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: "管理", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "模型", exact: true }).click();
  for (const tab of ["本地 CLI", "厂商账户", "模型"]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "模型", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("tab", { name: "模型", exact: true }),
    ).toBeVisible();
  }
  await page.screenshot({ path: join(artifacts, "models.png") });
  await page.getByRole("button", { name: "用量统计", exact: true }).click();
  await expect
    .poll(() => guest("document.querySelector('h1')?.textContent"))
    .toBe("用量统计");
  await expect
    .poll(() => guest("document.querySelectorAll('.mu-usage-stat').length"))
    .toBe(8);
  expect(
    await guest("getComputedStyle(document.querySelector('h1')).fontSize"),
  ).toBe("20px");
  const overviewHeight = await guest(
    "document.querySelector('.usage-stats').getBoundingClientRect().height",
  );
  expect(overviewHeight).toBeLessThan(150);
  await capture("usage-light");
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page.getByRole("combobox", { name: "显示模式", exact: true }).click();
  await page.getByRole("option", { name: "深色", exact: true }).click();
  await page.getByRole("button", { name: "用量统计", exact: true }).click();
  await expect
    .poll(() =>
      guest("document.querySelector('.usage-settings-ui')?.dataset.theme"),
    )
    .toBe("dark");
  await capture("usage-dark");
  await page.getByRole("button", { name: "桌面宠物", exact: true }).click();
  await expect
    .poll(() => guest("document.querySelector('h1')?.textContent"))
    .toBe("桌面宠物");
  await expect
    .poll(() =>
      guest("document.querySelector('.pets-settings')?.dataset.theme"),
    )
    .toBe("dark");
  expect(
    await guest("getComputedStyle(document.querySelector('h1')).fontSize"),
  ).toBe("20px");
  await capture("pets-dark");
  console.log(
    `PASS: settings shell, removed descriptions, model tabs and usage theme. ${artifacts}`,
  );
} finally {
  await app.close();
}
