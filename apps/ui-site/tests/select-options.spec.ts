import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/fixtures/select-options.html");
});

test("selected labels and icons are complete on mount and follow external values", async ({
  page,
}) => {
  const input = page.getByRole("combobox", { name: "Controlled" });
  await expect(page.locator("form")).toHaveAttribute(
    "data-initial-label",
    "Alpha",
  );
  await expect(input.locator("[data-icon=alpha]")).toHaveCount(1);
  await expect(page.getByRole("combobox", { name: "Default" })).toHaveText(
    "Charlie",
  );
  await page.getByRole("button", { name: "Use Charlie" }).click();
  await expect(input).toHaveText("Charlie");
  await expect(input.locator("[data-icon=alpha]")).toHaveCount(0);
  await page.getByRole("button", { name: "Show options" }).click();
  await expect(page.getByRole("option", { name: /Charlie/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "External" })).toBeFocused();
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(input).toHaveText("Alpha");
});

test("first focus supports closed typeahead and opens with the selected item focused", async ({
  page,
}) => {
  const input = page.getByRole("combobox", { name: "Controlled" });
  await input.focus();
  await input.press("c");
  await expect(input).toHaveText("Charlie");
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await input.press("ArrowDown");
  await expect(page.getByRole("option", { name: /Charlie/ })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("option", { name: "Alpha" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(input).toHaveText("Alpha");
  await expect(input).toBeFocused();
});

test("first pointer open allows selection and preserves form reset", async ({
  page,
}) => {
  const input = page.getByRole("combobox", { name: "Controlled" });
  await input.click();
  await expect(page.getByRole("option", { name: "Bravo" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.getByRole("option", { name: /Charlie/ }).click();
  await expect(input).toHaveText("Charlie");
  await expect(page.locator("form")).toHaveAttribute("data-changed", "c");
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(input).toHaveText("Alpha");
});
