import { expect, test } from "@playwright/test";

test("original question flow: single choice advances, multiple choice, back, skip and retry", async ({
  page,
}) => {
  await page.goto("/agent-forms.html?locale=en");
  const card = page.locator(".yomni-reference-ask");
  await card.getByRole("radio", { name: /Designer/ }).click();
  await expect(card).toContainText("Question 2 of 3");
  await card.getByRole("checkbox", { name: "单选", exact: true }).click();
  await card.getByRole("checkbox", { name: "多选", exact: true }).click();
  await card.getByRole("button", { name: /Back/ }).click();
  await expect(card.getByRole("radio", { name: /Designer/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await card.getByRole("radio", { name: /Designer/ }).click();
  await expect(
    card.getByRole("checkbox", { name: "多选", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await card.getByRole("button", { name: /Continue/ }).click();
  await card.getByRole("button", { name: /Skip/ }).click();
  await expect(page.getByRole("alert")).toContainText("草稿已保留");
  await card.getByRole("button", { name: /Skip/ }).click();
  await expect(page.getByTestId("answers")).toContainText(
    '"selectedIds":["single","multiple"]',
  );
  await expect(page.getByTestId("answers")).toContainText('"skipped":true');
  const saved = await page.getByTestId("answers").textContent();
  await page.keyboard.press("1");
  await expect(page.getByTestId("answers")).toHaveText(saved!);
});

test("original todo completion folds and new work reopens; narrow viewport fits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/agent-forms.html");
  const header = page.locator(".yomni-reference-todo button").first();
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "完成全部任务", exact: true }).click();
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "加入新任务", exact: true }).click();
  await expect(header).toHaveAttribute("aria-expanded", "true");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "test-results/agent-forms-mobile.png",
    fullPage: true,
  });
});

test("number shortcuts, supplemental answers and free text keep the original flow", async ({
  page,
}) => {
  await page.goto("/agent-forms.html?locale=en");
  const card = page.locator(".yomni-reference-ask");
  await page.keyboard.press("2");
  await expect(card).toContainText("Question 2 of 3");
  await page.keyboard.press("1");
  await card
    .getByRole("textbox", { name: "Describe in your own words", exact: true })
    .fill("还需要补充回答");
  await card.getByRole("button", { name: /Continue/ }).click();
  await card
    .getByRole("textbox", { name: "还有其他要求吗？", exact: true })
    .fill("保留原样式和动画");
  await card.getByRole("button", { name: /Finish/ }).click();
  await expect(page.getByRole("alert")).toContainText("草稿已保留");
  await card.getByRole("button", { name: /Finish/ }).click();
  const answers = JSON.parse(
    (await page.getByTestId("answers").textContent())!,
  );
  expect(answers.direction.selectedIds).toEqual(["engineer"]);
  expect(answers.features.selectedIds).toEqual(["single"]);
  expect(answers.features.otherText).toBe("还需要补充回答");
  expect(answers.details.otherText).toBe("保留原样式和动画");
});

test("original reference styles render in both themes without host style pollution", async ({
  page,
}) => {
  await page.goto("/agent-forms.html");
  await page.evaluate(() => document.fonts.ready);
  expect(
    await page.evaluate(
      () =>
        document.fonts.check('16px "Inter"') &&
        document.fonts.check('16px "Geist"'),
    ),
  ).toBe(true);
  const card = page.locator(".yomni-reference-ask > div");
  await expect(card).toHaveCSS("max-width", "520px");
  await expect(card).toHaveCSS("border-radius", "12px");
  await expect(card).toHaveCSS("background-color", "rgb(37, 37, 37)");
  await expect(page.locator(".yomni-reference-todo > section")).toHaveCSS(
    "border-radius",
    "16px",
  );
  await page
    .locator(".yomni-reference-ask")
    .getByRole("radio", { name: /Designer/ })
    .hover();
  await page.waitForTimeout(600);
  await page.screenshot({
    path: "test-results/agent-forms-dark.png",
    fullPage: true,
  });
  await card.screenshot({
    path: "test-results/ask-user-questions-reference.png",
  });
  await page
    .locator(".yomni-reference-todo > section")
    .screenshot({ path: "test-results/todo-list-reference.png" });
  await page.getByRole("button", { name: "切换主题", exact: true }).click();
  await expect(card).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.screenshot({
    path: "test-results/agent-forms-light.png",
    fullPage: true,
  });
});
