import { expect, test, type Page } from "@playwright/test";

const group = (page: Page, id: string) =>
  page.locator(`[data-sidebar-group="${id}"]`);
const ids = (page: Page, id: string) =>
  group(page, id)
    .locator("[data-sidebar-item]")
    .evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLElement).dataset.sidebarItem),
    );
async function stableSelection(page: Page) {
  await expect
    .poll(() =>
      page
        .locator('[data-sidebar-item][aria-current="page"]')
        .evaluate((button) => {
          const active = button.querySelector(".mu-animated-sidebar-active");
          if (!active) return false;
          const a = active.getBoundingClientRect(),
            b = button.getBoundingClientRect();
          return (
            Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5
          );
        }),
    )
    .toBe(true);
}
async function open(page: Page, theme = "light") {
  await page.goto(`/tests/fixtures/settings-navigation.html?theme=${theme}`);
  await expect(
    page.getByRole("button", { name: "Organize settings", exact: true }),
  ).toBeVisible();
}
async function drag(
  page: Page,
  id: string,
  target: ReturnType<Page["locator"]>,
) {
  await page
    .locator(`[data-sidebar-item="${id}"]`)
    .dragTo(target, { targetPosition: { x: 40, y: 3 } });
}
async function create(page: Page, name: string) {
  await page
    .getByRole("button", { name: "Organize settings", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "New category", exact: true })
    .click();
  await page.getByRole("textbox", { name: "Category name" }).fill(name);
  await page.getByRole("textbox", { name: "Category name" }).press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

for (const theme of ["light", "dark"])
  test(`reorders and recategorizes real settings navigation with persistence (${theme})`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await open(page, theme);
    expect(await ids(page, "application")).toEqual([
      "general",
      "theme",
      "notifications",
    ]);
    expect(await ids(page, "other")).toEqual([
      "plugin:terminal",
      "plugin:browser",
    ]);
    await drag(
      page,
      "plugin:browser",
      page.locator('[data-sidebar-item="plugin:terminal"]'),
    );
    await expect
      .poll(() => ids(page, "other"))
      .toEqual(["plugin:browser", "plugin:terminal"]);
    await drag(
      page,
      "network",
      group(page, "other").getByText("Other settings", { exact: true }),
    );
    await expect
      .poll(() => ids(page, "other"))
      .toEqual(["plugin:browser", "plugin:terminal", "network"]);
    await page.reload();
    await expect
      .poll(() => ids(page, "other"))
      .toEqual(["plugin:browser", "plugin:terminal", "network"]);
    await page
      .getByRole("button", { name: "Network proxy", exact: true })
      .click();
    await expect(page.locator("[data-current]")).toHaveText("Network proxy");
    await page
      .getByRole("button", { name: "Open from message center" })
      .click();
    await expect(page.locator("[data-current]")).toHaveText("Notifications");
    await stableSelection(page);
    await page.screenshot({
      path: testInfo.outputPath(`${theme}-grouped.png`),
    });
    expect(errors).toEqual([]);
  });

test("custom categories survive rename, disabled plugins and new pages; reset preserves values", async ({
  page,
}, testInfo) => {
  await open(page);
  await page
    .getByRole("textbox", { name: "Page setting" })
    .fill("My saved setting");
  await create(page, "Work");
  const custom = page.locator('[data-sidebar-group^="custom:"]');
  await drag(
    page,
    "plugin:terminal",
    custom.getByText("Work", { exact: true }),
  );
  await expect(custom.locator("[data-sidebar-item]")).toHaveAttribute(
    "data-sidebar-item",
    "plugin:terminal",
  );
  await page
    .getByRole("button", { name: "Category actions: Work", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Rename category", exact: true })
    .click();
  await page.getByRole("textbox", { name: "Category name" }).fill("Daily");
  await page.screenshot({
    path: testInfo.outputPath("rename-category-dialog.png"),
  });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await page.getByRole("button", { name: "Toggle terminal" }).click();
  await expect(custom.locator("[data-sidebar-item]")).toHaveCount(0);
  await page.getByRole("button", { name: "Install extra" }).click();
  await expect(
    group(page, "other").getByRole("button", {
      name: "Extra plugin",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Toggle terminal" }).click();
  await expect(
    custom.getByRole("button", { name: "Terminal", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 760, height: 740 });
  await page.screenshot({
    path: testInfo.outputPath("narrow-custom-category.png"),
  });
  await page
    .getByRole("button", { name: "Category actions: Daily", exact: true })
    .click();
  await expect
    .poll(() =>
      page
        .locator(".mu-popover-morph:popover-open")
        .evaluate((element) => getComputedStyle(element).clipPath),
    )
    .toBe("none");
  await page.screenshot({
    path: testInfo.outputPath("category-actions-menu.png"),
  });
  await page
    .getByRole("menuitem", { name: "Delete category", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete category", exact: true })
    .click();
  await expect(custom).toHaveCount(0);
  await expect(
    group(page, "other").getByRole("button", { name: "Terminal", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Organize settings", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Restore default layout", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Restore default layout", exact: true })
    .click();
  await expect(page.getByRole("textbox", { name: "Page setting" })).toHaveValue(
    "My saved setting",
  );
  await expect
    .poll(() => ids(page, "other"))
    .toEqual(["plugin:terminal", "plugin:browser", "plugin:extra"]);
});

test("supports keyboard movement, cancel, Chinese labels and synchronization between windows", async ({
  page,
  context,
}) => {
  await open(page);
  const second = await context.newPage();
  await open(second);
  await page.getByRole("button", { name: "General", exact: true }).focus();
  for (let index = 0; index < 3; index++) {
    await page.keyboard.press("Alt+ArrowRight");
    await expect(
      page.getByRole("button", { name: "General", exact: true }),
    ).toBeFocused();
  }
  await expect
    .poll(() => ids(second, "other"))
    .toEqual(["plugin:terminal", "plugin:browser", "general"]);
  await expect(
    page.getByRole("button", { name: "General", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Alt+ArrowUp");
  await expect
    .poll(() => ids(page, "other"))
    .toEqual(["plugin:terminal", "general", "plugin:browser"]);
  await page
    .getByRole("button", { name: "Organize settings", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "New category", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Language", exact: true }).click();
  await expect(
    group(page, "application").getByText("通用设置", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "整理设置", exact: true }),
  ).toBeVisible();
  await second.close();
});
