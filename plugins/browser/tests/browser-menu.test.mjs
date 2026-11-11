import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { hostPanelFixture } from "./host-panel-fixture.mjs";

const { chromium, expect } = createRequire(import.meta.url)("@playwright/test");
const fixture = await hostPanelFixture({ source: true });
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const screenshots = (process.env.YOMNI_BROWSER_SCREENSHOTS ?? process.env.PAL_BROWSER_SCREENSHOTS);
if (screenshots) await mkdir(screenshots, { recursive: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1100, height: 850 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  await page.addInitScript(() => {
    window.commands = [];
    window.layouts = [];
    window.menuRequests = [];
    window.settingsRequests = [];
    const initial = {
      locale: "zh-CN",
      theme: { mode: "light" },
      view: { data: { bookmarks: [] } },
    };
    let state = {
      url: `${location.origin}/document`,
      title: "Local fixture",
      loading: false,
      canGoBack: true,
      canGoForward: false,
      tabs: [],
      zoomFactor: 1,
    };
    window.browserApi = {
      snapshot: async () => initial,
      onChanged: () => () => {},
      toast: { show: async () => {} },
      dialog: {},
      command: { execute: async () => ({ bookmarks: [] }) },
      services: {
        call: async () => {
          throw new Error("Unexpected service call");
        },
      },
      openSettings: async (section) => window.settingsRequests.push(section),
      menu: {
        prepare: async () => {},
        dismiss: () => {},
        show: async (request, onAction) => {
          window.menuRequests.push(request);
          if (window.menuAction) await onAction(window.menuAction);
          return window.menuSelection ?? null;
        },
      },
      webPreview: {
        onChanged: (listener) => {
          window.paint = (next) => {
            state = { ...state, ...next };
            listener(state);
          };
          return () => {};
        },
        command: async (command) => {
          window.commands.push(command);
          if (command.type === "zoom")
            state = { ...state, zoomFactor: command.factor };
          if (command.type === "tabs-mode")
            state = { ...state, multipleTabs: command.multiple };
          if (command.type === "stop") state = { ...state, loading: false };
          if (command.type === "navigate")
            state = { ...state, url: command.url };
          return state;
        },
        layout: async (bounds) => window.layouts.push(bounds),
        capture: async () => "",
      },
    };
  });
  await page.goto(fixture.url);
  const menu = page.getByRole("button", { name: "浏览器菜单", exact: true });
  await expect(menu).toBeVisible();
  await expect(
    page.getByRole("button", { name: "刷新", exact: true }).locator("svg"),
  ).toBeVisible();
  // Native menu cancellation returns null; there is no in-page menu DOM.
  for (let i = 1; i <= 3; i++) {
    await menu.click();
    await expect
      .poll(() => page.evaluate(() => window.menuRequests.length))
      .toBe(i);
  }
  assert.ok(
    await page.evaluate(() =>
      window.menuRequests
        .at(-1)
        .items.some((item) => item.id === "settings:settings"),
    ),
  );
  await page.evaluate(() => {
    window.menuAction = "zoom-in";
  });
  await menu.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.commands.findLast((command) => command.type === "zoom"),
      ),
    )
    .toEqual({ type: "zoom", factor: 1.1 });
  await page.evaluate(() => {
    window.menuAction = undefined;
    window.menuSelection = "settings:settings";
  });
  await menu.click();
  await expect
    .poll(() => page.evaluate(() => window.settingsRequests))
    .toEqual([""]);
  await page.evaluate(() => window.paint({ loading: true }));
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.commands.at(-1).type))
    .toBe("stop");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.layouts.some(
          (bounds) => bounds.visible && bounds.width > 0 && bounds.height > 0,
        ),
      ),
    )
    .toBe(true);
  // The surrounding desktop window remains wide; the toolbar must respond to
  // its own panel width rather than the document viewport.
  const address = page.locator(".browser-address input");
  for (const [index, width] of [410, 1100, 410].entries()) {
    await page.evaluate((width) => {
      document.querySelector("#panel").style.width = `${width}px`;
      window.menuSelection = undefined;
    }, width);
    await expect
      .poll(() =>
        address.evaluate((element) => element.getBoundingClientRect().width),
      )
      .toBeGreaterThan(150);
    const target = `http://127.0.0.1:43123/round-${index}`;
    await address.fill(target);
    await address.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.commands.findLast((command) => command.type === "navigate")
              ?.url,
        ),
      )
      .toBe(target);
    await expect
      .poll(() =>
        page.locator(".browser-toolbar").evaluate((toolbar) => {
          const bounds = toolbar.getBoundingClientRect();
          return (
            toolbar.scrollWidth <= toolbar.clientWidth &&
            [...toolbar.querySelectorAll("button,input")].every((item) => {
              const box = item.getBoundingClientRect();
              return (
                box.width > 0 &&
                box.left >= bounds.left &&
                box.right <= bounds.right + 1
              );
            })
          );
        }),
      )
      .toBe(true);
    for (const selector of [
      ".browser-navigation",
      ".browser-annotate-toggle",
      ".browser-actions",
    ]) {
      await expect(page.locator(selector)).toBeVisible();
    }
    const before = await page.evaluate(() => window.menuRequests.length);
    await menu.click();
    await expect
      .poll(() => page.evaluate(() => window.menuRequests.length))
      .toBe(before + 1);
    await page.keyboard.press("Escape");
    console.log(
      "toolbar",
      await page.locator(".browser-toolbar").evaluate((toolbar) => ({
        panelWidth: toolbar.clientWidth,
        toolbarHeight: toolbar.clientHeight,
        addressWidth: toolbar.querySelector(".browser-address").clientWidth,
        inputWidth: toolbar.querySelector("input").clientWidth,
      })),
    );
    if (screenshots)
      await page
        .locator("#panel")
        .screenshot({ path: join(screenshots, `${index}-${width}-light.png`) });
  }
  if (screenshots) {
    await page.evaluate(async () =>
      window.renderBrowserSnapshot({
        ...(await window.browserApi.snapshot()),
        theme: {
          mode: "dark",
          accent: "#9aa7bd",
          colors: {
            page: "#181818",
            card: "#202020",
            control: "#292929",
            ink: "#ededed",
            muted: "#a0a0a0",
            line: "#383838",
            soft: "#303030",
          },
        },
      }),
    );
    await expect(page.locator(".browser-panel")).toHaveCSS(
      "background-color",
      "rgb(24, 24, 24)",
    );
    await page
      .locator("#panel")
      .screenshot({ path: join(screenshots, "410-dark.png") });
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: browser host panel menus, zoom/settings, loading stop, viewport bounds and editable 410→wide→410 toolbar without overflow.",
  );
} finally {
  await browser.close();
  await fixture.close();
}
