import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const root = await mkdtemp(join(tmpdir(), "modera-dock-ui-"));
const data = join(root, "profile"),
  project = join(root, "project");
await Promise.all([mkdir(data), mkdir(project)]);
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      { id: "default", name: "Dock test", path: project, source: "builtin" },
    ],
  }),
);
execFileSync("git", ["init"], { cwd: project, windowsHide: true });
await writeFile(join(project, "dock-example.txt"), "Dock fixture\n");

const launch = () =>
  electron.launch({
    args: [
      resolve("core/tests/desktop/bootstrap.mjs"),
      "--plugins-dir",
      bundledPluginPath(""),
    ],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_DATA_DIR: data,
      MODERA_CONFIG: "",
      MODERA_TRUSTED_CORE_PLUGINS_DIR: "",
      ELECTRON_RENDERER_URL: "",
    },
  });
let app;
try {
  app = await launch();
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => !!window.modera?.plugins);
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  });
  await page.evaluate(async () => {
    for (const id of [
      "modera.git",
      "modera.database",
      "modera.notifications",
      "modera.scheduler",
    ]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
    }
  });
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page
    .locator(".panel-launcher")
    .getByRole("button", { name: /^Git/ })
    .click();
  await expect(
    page
      .locator(".panel-region-right .panel-content:visible")
      .filter({ hasText: "dock-example.txt" }),
  ).toHaveCount(1);

  async function add(region, name) {
    await page
      .locator(`.panel-region-${region}`)
      .getByRole("button", { name: "新建面板" })
      .first()
      .click();
    await page.getByRole("menuitem", { name }).click();
  }
  await add("right", /数据库/);
  await add("right", /通知/);
  await page
    .locator(".panel-region-right")
    .getByRole("tab", { name: /数据库/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "移至底部面板" }).click();
  await expect(page.locator(".panel-region-right")).toBeVisible();
  await expect(page.locator(".panel-region-bottom")).toBeVisible();
  await expect(
    page.locator(".panel-region-bottom").getByRole("tab", { name: /数据库/ }),
  ).toBeVisible();

  await page
    .locator(".panel-region-right")
    .getByRole("tab", { name: /通知/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "向右拆分" }).click();
  await expect(
    page.locator(
      '.panel-region-right .panel-split[data-axis="horizontal"] > .panel-split-child',
    ),
  ).toHaveCount(2);
  await expect(page.locator(".panel-region-right .panel-pane")).toHaveCount(2);

  await add("bottom", /定时任务/);
  await page
    .locator(".panel-region-bottom")
    .getByRole("tab", { name: /定时任务/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "向下拆分" }).click();
  await expect(
    page.locator(
      '.panel-region-bottom .panel-split[data-axis="vertical"] > .panel-split-child',
    ),
  ).toHaveCount(2);
  await expect(page.locator(".panel-region-bottom .panel-pane")).toHaveCount(2);

  const right = page.locator(".panel-region-right");
  const beforeWidth = (await right.boundingBox()).width;
  const handle = page.getByRole("separator", { name: "调整面板宽度" });
  const bounds = await handle.boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x - 80, bounds.y + bounds.height / 2, { steps: 8 });
  await expect.poll(async () => (await right.boundingBox()).width).toBeGreaterThan(beforeWidth + 40);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.getByRole("separator", { name: "调整面板宽度" }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect
    .poll(async () => (await right.boundingBox()).width)
    .toBeGreaterThan(beforeWidth);
  const bottom = page.locator(".panel-region-bottom");
  const beforeHeight = (await bottom.boundingBox()).height;
  await page.getByRole("separator", { name: "调整底部面板高度" }).focus();
  await page.keyboard.press("ArrowUp");
  await expect
    .poll(async () => (await bottom.boundingBox()).height)
    .toBeGreaterThan(beforeHeight);
  const split = page.getByRole("separator", { name: "调整左右面板" });
  const oldRatio = Number(await split.getAttribute("aria-valuenow"));
  await split.focus();
  await page.keyboard.press("ArrowRight");
  await expect(split).toHaveAttribute("aria-valuenow", String(oldRatio + 5));

  await page
    .locator(".panel-region-right")
    .getByRole("tab", { name: /^Git/ })
    .click();
  await expect(
    page
      .locator(".panel-region-right .panel-content:visible")
      .filter({ hasText: "dock-example.txt" }),
  ).toHaveCount(1);
  await page.screenshot({ path: join(root, "dock.png") });
  expect(errors).toEqual([]);
  const originalSize = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].getContentSize(),
  );
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1000, 700),
  );
  await expect(page.locator(".panel-region-right")).toBeVisible();
  await expect(page.locator(".panel-region-bottom")).toBeVisible();
  await expect
    .poll(async () => {
      const dock = await page.locator(".panel-region-right").boundingBox();
      const viewportWidth = await page.evaluate(() => window.innerWidth);
      return dock.x >= 0 && dock.x + dock.width <= viewportWidth + 1;
    })
    .toBe(true);
  await app.evaluate(
    ({ BrowserWindow }, size) =>
      BrowserWindow.getAllWindows()[0].setContentSize(...size),
    originalSize,
  );
  console.log(
    "PASS: simultaneous right/bottom regions, horizontal/vertical splits, plugin content preserved",
    root,
  );
} finally {
  await app?.close();
}
