import { test, expect, type Page } from "@playwright/test";

const panel = (page: Page, id: string) => page.locator(`[data-panel="${id}"]`);
async function openFixture(page: Page, theme = "light") {
  await page.goto(`/tests/fixtures/page-transition.html?theme=${theme}`);
  await expect(panel(page, "old")).toBeVisible();
  await expect(panel(page, "old")).toHaveAttribute("data-visible", "true");
}
async function click(page: Page, label: string) {
  await page.getByRole("button", { name: label, exact: true }).click();
}
async function metrics(page: Page) {
  return page.evaluate(() => window.pageTransitionFixture.snapshot());
}

for (const theme of ["light", "dark"]) {
  test(`keeps the displayed page until preparation commits without remounting the candidate (${theme})`, async ({
    page,
  }, testInfo) => {
    await openFixture(page, theme);
    await page
      .getByRole("textbox", { name: "old draft" })
      .fill("Existing page draft");
    await click(page, "Open pending");
    await expect(panel(page, "old")).toBeVisible();
    await expect(panel(page, "pending")).toBeHidden();
    await expect(page.locator('[data-page-frame="pending"]')).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    await expect(panel(page, "pending")).toHaveAttribute(
      "data-visible",
      "false",
    );
    const input = await panel(page, "pending").locator("input").elementHandle();
    await input!.evaluate((node) => {
      (node as HTMLInputElement).value = "Prepared page draft";
    });
    const before = await metrics(page);
    await page.screenshot({
      path: testInfo.outputPath(`${theme}-preparing.png`),
    });
    await click(page, "Resolve pending");
    await expect(panel(page, "pending")).toBeVisible();
    await expect(panel(page, "old")).toHaveCount(0);
    await expect(
      page.getByRole("textbox", { name: "pending draft" }),
    ).toHaveValue("Prepared page draft");
    expect(
      await panel(page, "pending")
        .locator("input")
        .evaluate((node, saved) => node === saved, input),
    ).toBe(true);
    const after = await metrics(page);
    expect(after.mounts["one/pending"]).toBe(before.mounts["one/pending"]);
    expect(after.unmounts["one/pending"]).toBe(before.unmounts["one/pending"]);
    expect(after.mounts["one/old"] - after.unmounts["one/old"]).toBe(0);
    await expect(page.locator("[data-page-frame]")).toHaveCount(1);
    await page.screenshot({
      path: testInfo.outputPath(`${theme}-committed.png`),
    });
    await input!.dispose();
  });
}

test("waits for Suspense and nested loaders before switching the visible page", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 760, height: 650 });
  await openFixture(page);
  await click(page, "Open suspense");
  await expect(panel(page, "old")).toBeVisible();
  await expect(page.locator('[data-page-frame="suspense"]')).toBeHidden();
  await click(page, "Resolve suspense");
  await expect(panel(page, "suspense")).toBeVisible();
  await click(page, "Open nested");
  await expect(panel(page, "suspense")).toBeVisible();
  await expect(panel(page, "nested")).toBeHidden();
  await click(page, "Resolve outer");
  await expect(page.locator("[data-nested-inner]")).toHaveText("Inner loading");
  await expect(panel(page, "suspense")).toBeVisible();
  await expect(panel(page, "nested")).toBeHidden();
  await page.screenshot({
    path: testInfo.outputPath("narrow-nested-preparing.png"),
  });
  await click(page, "Resolve inner");
  await expect(panel(page, "nested")).toBeVisible();
  await expect(panel(page, "suspense")).toHaveCount(0);
});

test("releases a superseded candidate and ignores its late completion", async ({
  page,
}) => {
  await openFixture(page);
  await click(page, "Open a");
  await expect(panel(page, "a")).toBeHidden();
  await expect(panel(page, "a")).toHaveCount(1);
  await click(page, "Open b");
  await expect(panel(page, "a")).toHaveCount(0);
  await expect(panel(page, "old")).toBeVisible();
  await click(page, "Resolve a");
  await expect(panel(page, "old")).toBeVisible();
  await expect(panel(page, "b")).toBeHidden();
  expect((await metrics(page)).visible).not.toContain("one/a");
  const state = await metrics(page);
  expect(state.mounts["one/a"] - state.unmounts["one/a"]).toBe(0);
  await click(page, "Resolve b");
  await expect(panel(page, "b")).toBeVisible();
  await expect(page.locator("[data-page-frame]")).toHaveCount(1);
});

test("clears displayed and preparing content across scope changes", async ({
  page,
}) => {
  await openFixture(page);
  await click(page, "Open pending");
  await expect(panel(page, "old")).toBeVisible();
  await click(page, "Switch scope");
  await expect(page.locator('[data-panel][data-scope="one"]')).toHaveCount(0);
  await expect(panel(page, "pending")).toHaveAttribute("data-scope", "two");
  await expect(panel(page, "pending")).toBeHidden();
  await click(page, "Resolve pending");
  await expect(panel(page, "pending")).toBeVisible();
  await expect(panel(page, "pending")).toHaveAttribute("data-scope", "two");
});

test("retains the displayed page when preparation fails and retries the failed target", async ({
  page,
}, testInfo) => {
  await openFixture(page, "dark");
  await click(page, "Open failure");
  await click(page, "Fail preparation");
  await expect(page.getByRole("alert")).toContainText(
    "This page could not be opened",
  );
  await expect(panel(page, "old")).toBeVisible();
  await expect(panel(page, "failure")).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("preparation-failure.png"),
  });
  await click(page, "Resolve failure");
  await click(page, "Retry");
  await expect(panel(page, "failure")).toBeVisible();
  await expect(panel(page, "old")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("retries a render error in the already displayed page with a fresh boundary", async ({
  page,
}, testInfo) => {
  await openFixture(page);
  await click(page, "Open throwing");
  await expect(panel(page, "throwing")).toBeVisible();
  const before = await metrics(page);
  await click(page, "Throw visible");
  await expect(page.getByRole("alert")).toContainText(
    "This page could not be opened",
  );
  await expect(panel(page, "throwing")).toHaveCount(0);
  await click(page, "Clear render fault");
  await click(page, "Retry");
  await expect(panel(page, "throwing")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect((await metrics(page)).mounts["one/throwing"]).toBeGreaterThan(
    before.mounts["one/throwing"],
  );
  await page.screenshot({
    path: testInfo.outputPath("visible-render-recovered.png"),
  });
});
