import { test, expect, type Page, type Locator } from "@playwright/test";

async function open(page: Page, query = "theme=dark", nested = true) {
  await page.goto(`/tests/fixtures/dialog-overlays.html?${query}`);
  await page
    .getByRole("button", {
      name: nested ? "Open settings" : "Open direct",
      exact: true,
    })
    .click();
  if (nested)
    await page
      .getByRole("button", { name: "Add service", exact: true })
      .click();
  await expect(
    page.getByRole("dialog", { name: "Add AI service", exact: true }),
  ).toBeVisible();
}
async function hit(option: Locator) {
  return option.evaluate((element) => {
    const r = element.getBoundingClientRect();
    const root = element.getRootNode() as Document | ShadowRoot;
    const target = root.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return r.top >= 0 && r.bottom <= innerHeight && element.contains(target);
  });
}
async function bottom(page: Page, list: Locator) {
  await list.hover();
  await page.mouse.wheel(0, 10000);
  await expect
    .poll(() =>
      list
        .locator('[role="option"]')
        .last()
        .evaluate((element) => {
          const r = element.getBoundingClientRect();
          const root = element.getRootNode() as Document | ShadowRoot;
          return element.contains(
            root.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
          );
        }),
    )
    .toBe(true);
}
for (const query of [
  "theme=light",
  "theme=dark",
  "theme=dark&shadow=1",
  "theme=dark&shadow=1&external=1",
]) {
  test(`nested provider list can reach and click the last entry (${query})`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1100, height: 720 });
    await open(page, query);
    await page.getByRole("combobox", { name: "Service", exact: true }).click();
    const list = page.getByRole("listbox");
    await bottom(page, list);
    const last = list.getByRole("option").last();
    const text = await last.innerText();
    expect(await hit(last)).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("nested-provider-list.png"),
    });
    await last.click();
    await expect(list).toHaveCount(0);
    await expect(page.locator("[data-picked]")).not.toHaveText("none");
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("dialog", { name: "Add AI service", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("dialog", { name: "Settings", exact: true }),
    ).toBeVisible();
    expect(text.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
}
for (const kind of ["select", "compound", "search", "multi"]) {
  test(`shared ${kind} respects nested modal scrolling and selection`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({
      width: 760,
      height: kind === "search" || kind === "multi" ? 400 : 540,
    });
    await open(page);
    const editor = page.getByRole("dialog", {
      name: "Add AI service",
      exact: true,
    });
    await editor.getByRole("button", { name: kind, exact: true }).click();
    const control = editor.getByRole("combobox");
    await control.click();
    const list = page.getByRole("listbox");
    await bottom(page, list);
    await expect(list.getByRole("option").last()).toHaveText("Option 79");
    expect(await hit(list.getByRole("option").last())).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("narrow-list.png") });
    await list.getByRole("option").last().click();
    await expect(
      editor.locator(kind === "multi" ? "[data-multi]" : "[data-selected]"),
    ).toHaveText("item-79");
    if (kind === "multi") {
      await expect(list).toBeVisible();
      await page.keyboard.press("Escape");
    }
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await control.click();
    await page.keyboard.press("Escape");
    await expect(editor).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);
    await expect(
      page.getByRole("dialog", { name: "Settings", exact: true }),
    ).toBeVisible();
  });
}

test("dialog focus, background lock and nested menu remain usable", async ({
  page,
}) => {
  await open(page);
  const editor = page.getByRole("dialog", {
    name: "Add AI service",
    exact: true,
  });
  await expect(editor).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    editor.getByRole("button", { name: "Close", exact: true }),
  ).toBeFocused();
  await editor.getByRole("button", { name: "menu", exact: true }).click();
  await editor.getByRole("button", { name: "Actions", exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCSS("--fixture-theme", "kept");
  await page
    .getByRole("menuitem", { name: "Choose entry", exact: true })
    .click();
  await expect(editor.locator("[data-picked]")).toHaveText("menu");
  await page.evaluate(() => {
    document.body.style.height = "200vh";
  });
  const viewport = page.viewportSize()!;
  await page.mouse.move(viewport.width - 8, viewport.height - 8);
  await page.mouse.wheel(0, 400);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(
    await page
      .getByRole("textbox", { name: "Background field", includeHidden: true })
      .evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
        );
      }),
  ).toBe(false);
  await editor.getByRole("button", { name: "Done", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Background field" }),
  ).toBeEnabled();
  await page.mouse.wheel(0, 400);
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(0);
});

test("multi-select keeps its input and popup together in an external ShadowRoot", async ({
  page,
}) => {
  await open(page, "theme=dark&shadow=1&external=1");
  const editor = page.getByRole("dialog", {
    name: "Add AI service",
    exact: true,
  });
  await editor.getByRole("button", { name: "multi", exact: true }).click();
  await editor.getByRole("combobox").click();
  const list = page.getByRole("listbox");
  await bottom(page, list);
  await list.getByRole("option").last().click();
  await expect(editor.locator("[data-multi]")).toHaveText("item-79");
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(editor).toBeVisible();
});

test("a direct service dialog keeps the last entry reachable after viewport resize", async ({
  page,
}) => {
  await open(page, "theme=light", false);
  await page.getByRole("combobox", { name: "Service", exact: true }).click();
  await page.setViewportSize({ width: 820, height: 540 });
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.getByRole("combobox", { name: "Service", exact: true }).click();
  const list = page.getByRole("listbox");
  await bottom(page, list);
  expect(await hit(list.getByRole("option").last())).toBe(true);
  await list.getByRole("option").last().click();
  await expect(page.locator("[data-picked]")).not.toHaveText("none");
});

for (const [variant, query] of [
  ["external ShadowRoot", "&shadow=1&external=1"],
  ["without an interaction boundary", ""],
]) {
  test(`a worktree dialog stays above the project popover and restores menu focus (${variant})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 820, height: 540 });
    await page.goto(
      `/tests/fixtures/dialog-overlays.html?project-popover=1${query}`,
    );
    await page.getByRole("button", { name: "Open project actions" }).click();
    const panel = page.locator(".fixture-project-popover:popover-open");
    await expect(panel).toHaveAttribute("popover", "manual");
    const originalPanel = await panel.elementHandle();
    const trigger = panel.getByRole("button", { name: "Worktree actions" });
    const action = page.getByRole("menuitem", { name: "Create worktree" });
    const dialog = page.getByRole("dialog", { name: "Create worktree" });
    const close = dialog.getByRole("button", { name: "Close", exact: true });
    async function openFromMenu() {
      await trigger.press("Enter");
      await expect(action).toBeFocused();
      await action.press("Enter");
      await expect(dialog).toBeFocused();
    }

    await openFromMenu();
    await expect(panel).toHaveAttribute("popover", "manual");
    const panelBounds = (await panel.boundingBox())!;
    const closeBounds = (await close.boundingBox())!;
    const closeCenterX = closeBounds.x + closeBounds.width / 2;
    const closeCenterY = closeBounds.y + closeBounds.height / 2;
    expect(closeCenterX).toBeGreaterThan(panelBounds.x);
    expect(closeCenterX).toBeLessThan(panelBounds.x + panelBounds.width);
    expect(closeCenterY).toBeGreaterThan(panelBounds.y);
    expect(closeCenterY).toBeLessThan(panelBounds.y + panelBounds.height);
    expect(
      await hit(close),
      "The dialog close button must receive the click",
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("worktree-dialog.png") });
    await close.click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await expect(page.locator(".yomni-menu-popover:popover-open")).toHaveCount(
      0,
    );
    await openFromMenu();
    const branch = dialog.getByRole("combobox", { name: "Base branch" });
    const list = page.getByRole("listbox");
    await branch.click();
    await expect(list).toBeVisible();
    await expect(panel).toHaveAttribute("popover", "manual");
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(branch).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(panel).toHaveAttribute("popover", "manual");
    expect(
      await panel.evaluate(
        (node, original) => node === original,
        originalPanel,
      ),
    ).toBe(true);

    await page.getByRole("textbox", { name: "Background field" }).click();
    await expect(panel).toHaveCount(0);
  });
}
