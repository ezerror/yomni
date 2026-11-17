import { expect, test } from "@playwright/test";

test("groups all five provided commands and applies type, group and parameter searches to both roles", async ({
  page,
}) => {
  await page.goto("/extension-access.html");
  const requested = page.getByRole("region", {
    name: "Used by this plugin",
    exact: true,
  });
  const provided = page.getByRole("region", {
    name: "Provided by this plugin",
    exact: true,
  });
  await expect(requested.getByRole("listitem")).toHaveCount(3);
  await expect(
    provided.getByRole("region", { name: "Agents", exact: true }),
  ).toHaveCount(1);
  await expect(provided.getByRole("listitem")).toHaveCount(5);
  await expect(provided.locator("details[open]")).toHaveCount(0);
  await page.getByRole("button", { name: "Write", exact: true }).click();
  await expect(requested.getByRole("listitem")).toHaveCount(1);
  await expect(provided.getByRole("listitem")).toHaveCount(2);
  await expect(provided).toContainText("Configure an agent");
  await page.getByRole("button", { name: "All", exact: true }).click();
  const search = page.getByRole("textbox", { name: "Search capabilities" });
  await search.fill("agents");
  await expect(requested).toHaveCount(0);
  await expect(provided.getByRole("listitem")).toHaveCount(5);
  await search.fill("agentId");
  await expect(provided.getByRole("listitem")).toHaveCount(3);
  await search.fill("configuration");
  await expect(provided.getByRole("listitem")).toHaveCount(3);
  await search.fill("no such capability");
  await expect(page.getByRole("status")).toHaveText(
    "No matching capabilities.",
  );
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(provided.getByRole("listitem")).toHaveCount(5);
});

test("keeps internal commands out of the public directory and preserves incomplete declarations", async ({
  page,
}) => {
  await page.goto("/extension-access.html");
  await page
    .getByRole("button", { name: "All capabilities", exact: true })
    .click();
  const catalog = page.getByRole("region", {
    name: "Available capabilities",
    exact: true,
  });
  await expect(catalog.getByRole("listitem")).toHaveCount(6);
  await expect(
    catalog.getByText("Plugin internal command", { exact: true }),
  ).toHaveCount(0);
  await expect(catalog).toContainText("Declaration incomplete");
  await expect(
    page.getByRole("button", { name: "Declaration incomplete", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("textbox", { name: "Search capabilities" }).fill("url");
  await expect(catalog.getByRole("listitem")).toHaveCount(1);
  await expect(catalog).toContainText("Send an HTTP request");
  await page
    .getByRole("textbox", { name: "Search capabilities" })
    .press("Escape");
  await page.getByRole("button", { name: "This plugin", exact: true }).click();
  await expect(
    page.getByText("Plugin internal command", { exact: true }),
  ).toHaveCount(4);
});

test("supports keyboard disclosure, translated installation review and narrow theme layouts", async ({
  page,
}) => {
  await page.goto("/extension-access.html");
  const firstRow = page.locator('[data-access-id="yomni.storage.read"]');
  await expect(firstRow.locator(".yomni-extension-access-description")).toHaveText(
    "Read this plugin's saved values.",
  );
  await expect(
    firstRow.getByText("Load the plugin's settings page.", { exact: false }),
  ).not.toBeVisible();
  const details = firstRow.locator("summary");
  await details.focus();
  await details.press("Enter");
  await expect(firstRow.locator("details")).toHaveAttribute("open", "");
  await expect(firstRow.locator("code").first()).toHaveText("yomni.storage.read");
  await expect(
    firstRow.getByText("Load the plugin's settings page.", { exact: false }),
  ).toBeVisible();
  await details.press("Enter");
  await expect(firstRow.locator("details")).not.toHaveAttribute("open");
  await page.getByRole("button", { name: "Toggle language" }).click();
  await expect(
    page.getByRole("heading", { name: "数据与操作能力", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "本插件提供的能力", exact: true })
      .getByRole("listitem"),
  ).toHaveCount(5);
  await page
    .getByRole("button", { name: "Toggle installation review" })
    .click();
  await expect(page.getByRole("textbox", { name: "搜索能力" })).toHaveCount(0);
  await expect(page.getByText("安装前声明", { exact: true })).toHaveCount(3);
  await expect(
    page
      .getByRole("region", { name: "本插件提供的能力", exact: true })
      .getByRole("listitem"),
  ).toHaveCount(5);
  await page
    .getByRole("button", { name: "Toggle installation review" })
    .click();
  for (const width of [1080, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      if (theme === "dark")
        await page.getByRole("button", { name: "Toggle theme" }).click();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `test-results/extension-access-${width}-${theme}.png`,
        fullPage: true,
        animations: "disabled",
      });
      if (theme === "dark")
        await page.getByRole("button", { name: "Toggle theme" }).click();
    }
  }
});
