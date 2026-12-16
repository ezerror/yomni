import assert from "node:assert/strict";
import { resizeNativeWorkbench } from "./native-window.mjs";

async function addSidebarControls(call, sessionId) {
  const id = "local.test-action-bars";
  const slot = "yomni.sidebar.footer.action";
  const ui = Array.from({ length: 5 }, (_, i) => ({
    id: id + ".action-" + i,
    slot,
  }));
  const sources = {
    "package.json": JSON.stringify({
      name: "local-test-action-bars",
      version: "0.1.0",
      type: "module",
      exports: "./dist/index.js",
      yomni: {
        id,
        apiVersion: 1,
        runtime: "node",
        manifest: "./yomni-manifest.json",
      },
      devDependencies: {
        "@yomni/plugin-sdk": "0.1.0",
        "@yomni/contracts": "0.1.0",
      },
    }),
    "yomni-manifest.json": JSON.stringify({
      title: "Test actions",
      permissions: [],
      extensions: [slot],
      declarations: { provides: { ui } },
    }),
    "src/index.ts": `export function activate() {
      return {ui: ${JSON.stringify(ui)}.map((item, index) => ({
        ...item,requiredPermissions:[],
        async render() {return {title:"Test action",children:[{type:"text",text:"A"+index}]};}
      }))};
    }`,
  };
  const revision = await call("pluginManagement", "prepareRevision", {
    sources,
  });
  assert.equal(revision.status, "validated", JSON.stringify(revision.checks));
  await call(
    "pluginManagement",
    "deployRevision",
    { id: revision.id, open: false },
    { scope: { sessionId } },
  );
}

export async function checkActionBars({
  app,
  page,
  call,
  expect,
  shot,
  sessionId,
}) {
  await addSidebarControls(call, sessionId);
  const header = page.locator(".plugin-header-slot:visible").last();
  const composer = page
    .locator(".plugin-composer-actions .yomni-overflow-action-bar:visible")
    .last();
  const footer = page.locator(".yomni-chat-sidebar-footer:visible").last();
  const button = (name) =>
    page
      .getByRole("button", { name, exact: true })
      .filter({ visible: true })
      .last();
  const popup = page.getByRole("dialog").filter({ visible: true }).last();
  const check = async (bar, limit) => {
    await expect(bar).toBeVisible();
    await expect
      .poll(() =>
        bar.evaluate((el, limit) => {
          const box = el.getBoundingClientRect();
          const rects = Array.from(
            el.querySelectorAll(
              ":scope > .yomni-overflow-action-row > *, :scope > .yomni-overflow-action-more:not([hidden])",
            ),
          )
            .map((item) => item.getBoundingClientRect())
            .filter((rect) => rect.width > 0);
          return (
            rects.length > 0 &&
            box.width > 0 &&
            box.width <= limit + 1 &&
            box.left >= 0 &&
            box.right <= innerWidth + 1 &&
            rects.every(
              (rect) =>
                rect.left >= box.left - 1 && rect.right <= box.right + 1,
            )
          );
        }, limit),
      )
      .toBe(true);
  };
  const exercise = async (bar, name, overflowItem) => {
    const more = bar.locator(":scope > .yomni-overflow-action-more:visible");
    await more.press("Enter");
    await expect(popup).toBeVisible();
    await popup.hover();
    if (overflowItem)
      await expect(
        popup.getByText(overflowItem, { exact: true }),
      ).toBeVisible();
    await shot(name);
    const fits = await popup.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return (
        r.left >= 0 &&
        r.top >= 0 &&
        r.right <= innerWidth + 1 &&
        r.bottom <= innerHeight + 1
      );
    });
    assert.ok(fits, "Action menu is within viewport");
    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
  };
  await call("appearance", "setMode", { mode: "light" });
  await resizeNativeWorkbench(app, page, 1360, 850);
  await check(header, 200);
  await check(composer, 100);
  await expect(footer).toHaveAttribute("data-orientation", "horizontal");
  await expect(footer.getByText("A4", { exact: true })).toBeVisible();
  await expect(footer.getByText("A0", { exact: true })).toBeVisible();
  await shot("bar-light");
  await exercise(header, "bar-header");
  await button("Collapse sidebar").click();
  await expect(button("Expand sidebar")).toBeVisible();
  await call("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 920, 660);
  await check(header, 200);
  await check(composer, 100);
  await expect(footer).toHaveAttribute("data-orientation", "vertical");
  await expect(footer.getByText("A0", { exact: true })).toBeVisible();
  await expect(footer.getByText("A4", { exact: true })).not.toBeVisible();
  await shot("bar-dark-collapsed");
  const voice = composer.locator(".plugin-audio-input button").last();
  await voice.focus();
  await expect(voice).toBeFocused();
  await exercise(
    footer.locator(".yomni-overflow-action-bar"),
    "bar-footer",
    "A4",
  );
  await button("Chat tools").press("Enter");
  const customize = page.getByText("Customize composer", { exact: true });
  await expect(customize).toBeVisible();
  await shot("bar-composer");
  await page.keyboard.press("Escape");
  await expect(customize).not.toBeVisible();
  await button("Expand sidebar").click();
  await expect(button("Collapse sidebar")).toBeVisible();
  await check(header, 200);
  await check(composer, 100);
  await expect(footer.getByText("A4", { exact: true })).toBeVisible();
  await shot("bar-dark");
  await resizeNativeWorkbench(app, page, 1360, 850);
  await call("appearance", "setMode", { mode: "light" });
}
