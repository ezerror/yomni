import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "modera-responsive-panels-"));
const artifacts = resolve("artifacts/desktop/responsive-panels");
await mkdir(artifacts, { recursive: true });
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
});
try {
  const page = await setupAdministrator(app, await app.firstWindow(), {
    username: "layout-test",
    password: "Layout-test-1234",
  });
  const nativeWindow = await app.browserWindow(page);
  expect(
    await nativeWindow.evaluate((window) => window.getMinimumSize()),
  ).toEqual([560, 600]);
  const shell = page.locator(".shell");
  const left = page.locator(".shell > .mu-chat-app-sidebar");
  const right = page.locator(".panel-region-right");
  const resize = async (width) => {
    const inset = await shell.evaluate(
      (element) => window.innerWidth - element.getBoundingClientRect().width,
    );
    await nativeWindow.evaluate((window, width) => {
      window.setContentSize(Math.round(width), 850);
    }, width + inset);
    await expect
      .poll(async () => Math.round((await shell.boundingBox()).width))
      .toBe(width);
  };
  const visible = async (leftOpen, rightOpen) => {
    await expect
      .poll(() =>
        shell.evaluate((e) => !e.classList.contains("sidebar-collapsed")),
      )
      .toBe(leftOpen);
    await expect
      .poll(() => right.evaluate((e) => !e.hasAttribute("data-hidden")))
      .toBe(rightOpen);
    await expect
      .poll(async () => (await left.boundingBox())?.width ?? 0)
      .toBe(leftOpen ? 340 : 0);
    await expect
      .poll(async () => {
        const width = (await right.boundingBox())?.width ?? 0;
        return rightOpen ? width >= 325 : width === 0;
      })
      .toBe(true);
  };
  const toggleLeft = () =>
    page.evaluate(() =>
      window.dispatchEvent(new Event("modera:toggle-sidebar")),
    );
  const openRight = () => page.locator(".panel-toggle").click();
  const closeRight = () =>
    right.getByRole("button", { name: "收起面板", exact: true }).click();

  await resize(1100);
  await openRight();
  await visible(true, true);
  // Crossing the former 1150px viewport rule must not widen a narrow panel.
  let previousWidth = (await right.boundingBox()).width;
  for (const width of [1090, 1080, 1070, 1040, 1000, 970]) {
    await resize(width);
    await visible(true, true);
    await expect
      .poll(async () => (await right.boundingBox()).width)
      .toBeLessThanOrEqual(previousWidth + 1);
    previousWidth = (await right.boundingBox()).width;
  }
  await resize(960);
  await visible(true, false);
  await resize(720);
  await visible(false, false);
  await page.screenshot({ path: join(artifacts, "both-collapsed.png") });
  await resize(800);
  await visible(true, false);
  await resize(1100);
  await visible(true, true);
  await page.screenshot({ path: join(artifacts, "both-restored.png") });

  // A manually closed right panel must stay closed after the full resize cycle.
  await closeRight();
  await resize(700);
  await visible(false, false);
  await resize(1100);
  await visible(true, false);

  // With the left panel manually closed, the right panel can use the free space.
  await toggleLeft();
  await openRight();
  await resize(800);
  await visible(false, true);
  await resize(700);
  await visible(false, false);
  await resize(800);
  await visible(false, true);

  // Explicit open/close actions work even below the automatic collapse threshold.
  await resize(600);
  await openRight();
  await visible(false, true);
  await closeRight();
  await toggleLeft();
  await visible(true, false);
  await toggleLeft();
  await resize(1100);
  await visible(false, false);
  console.log(
    "PASS: staged collapse/restore, both manual close preferences, narrow-window actions, and preserved 340px width",
  );
} finally {
  await app.close();
}
