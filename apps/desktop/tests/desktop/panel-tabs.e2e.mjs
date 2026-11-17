import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { randomUUID } from "node:crypto";

const data = await mkdtemp(join(tmpdir(), "yomni-panel-tabs-"));
const artifacts = resolve("artifacts/desktop", `panel-tabs-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const bootstrap = join(artifacts, "bootstrap.mjs");
await build({
  entryPoints: [resolve("tests/desktop/panel-tabs-bootstrap.mjs")],
  outfile: bootstrap,
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["electron"],
  define: { __dirname: JSON.stringify(resolve("out/main")) },
});
const application = await electron.launch({
  args: [bootstrap],
  env: {
    ...process.env,
    YOMNI_TEST_DATA: data,
    YOMNI_TEST_OUTPUT: resolve("out"),
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  const host = await application.firstWindow();
  await host.waitForFunction(() => !!window.yomni?.panelMenu);
  await application.evaluate(async ({ BrowserWindow, WebContentsView }) => {
    const parent = BrowserWindow.getAllWindows().find(
      (window) => !window.getParentWindow(),
    );
    const view = new WebContentsView({ webPreferences: { sandbox: true } });
    parent.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 900, height: 700 });
    await view.webContents.loadURL(
      "data:text/html,<body style='background:gold'>Native guest stays mounted</body>",
    );
    globalThis.panelTabsGuest = view;
  });
  for (const theme of ["light", "dark"]) {
    await host.evaluate(
      ({ theme, owner }) => {
        window.tabActions = [];
        window.stopTabActions?.();
        window.stopTabActions = window.yomni.panelMenu.onAction((event) => {
          if (event.owner === owner) window.tabActions.push(event.action);
        });
        window.tabResult = undefined;
        void window.yomni.panelMenu
          .show(
            {
              x: 100,
              y: 100,
              width: 300,
              tokens: { "--yomni-color-scheme": theme },
              tabList: {
                activeId: "39",
                searchLabel: "Search tabs",
                emptyLabel: "No matching tabs",
                closeLabel: "Close tab",
              },
              items: Array.from({ length: 40 }, (_, index) => ({
                id: String(index),
                label: `Document ${index} with a long title`,
                icon: "file",
                controls: {
                  value: "",
                  buttons: [{ id: `close-${index}`, label: "Close tab" }],
                },
              })),
            },
            owner,
          )
          .then((value) => {
            window.tabResult = value;
          });
      },
      { theme, owner: randomUUID() },
    );
    await expect
      .poll(() =>
        application.windows().some((page) => page.url().includes("/menu.html")),
      )
      .toBe(true);
    const popup = application
      .windows()
      .find((page) => page.url().includes("/menu.html"));
    await expect(
      popup.getByRole("dialog", { name: "Search tabs" }),
    ).toBeVisible();
    await expect(popup.locator(".yomni-scope").first()).toHaveAttribute(
      "data-theme",
      theme,
    );
    const input = popup.getByRole("textbox", { name: "Search tabs" });
    await expect(input).toBeFocused();
    await input.fill("Document 2 with");
    await popup
      .getByRole("button", {
        name: "Close tab: Document 2 with a long title",
        exact: true,
      })
      .click();
    await expect(popup.getByRole("status")).toHaveText("No matching tabs");
    await expect
      .poll(() => host.evaluate(() => window.tabActions))
      .toEqual(["close-2"]);
    await input.fill("Document 17 with");
    await popup.screenshot({ path: join(artifacts, `${theme}.png`) });
    await input.press("Enter");
    await expect.poll(() => host.evaluate(() => window.tabResult)).toBe("17");
    assert.equal(
      await application.evaluate(() =>
        globalThis.panelTabsGuest.webContents
          .getURL()
          .startsWith("data:text/html,"),
      ),
      true,
    );
  }
  await host.evaluate(() => {
    window.contextResult = undefined;
    void window.yomni.panelMenu
      .show({
        x: 100,
        y: 100,
        items: [
          { id: "move", label: "Move to bottom panel" },
          { id: "horizontal", label: "Split right" },
          { id: "vertical", label: "Split down" },
          { id: "separator", label: "", separator: true },
          { id: "close", label: "Close tab" },
          { id: "left", label: "Close tabs to the left", disabled: true },
          { id: "right", label: "Close tabs to the right", disabled: true },
        ],
      })
      .then((value) => {
        window.contextResult = value;
      });
  });
  const context = application
    .windows()
    .find((page) => page.url().includes("/menu.html"));
  await expect(context.getByRole("menuitem")).toHaveCount(6);
  await expect(context.locator(".yomni-menu-separator")).toHaveCount(1);
  const rows = await context.getByRole("menuitem").evaluateAll((nodes) =>
    nodes.map((node) => ({
      icon: !!node.querySelector("svg"),
      x: node.querySelector("span:last-child").getBoundingClientRect().left,
    })),
  );
  assert.ok(rows.every((row) => row.icon));
  assert.ok(rows.every((row) => Math.abs(row.x - rows[0].x) < 1));
  await context.screenshot({ path: join(artifacts, "tab-context.png") });
  await context
    .getByRole("menuitem", { name: "Close tab", exact: true })
    .click();
  await expect
    .poll(() => host.evaluate(() => window.contextResult))
    .toBe("close");
  console.log(`Panel tab native popup checks passed: ${artifacts}`);
} finally {
  await application.close();
}
