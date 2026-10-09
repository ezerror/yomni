import { expect, test } from "@playwright/test";

test("pending question has one original card; completion collapses and reveals every answer", async ({
  page,
}) => {
  await page.goto("/question-interaction.html");
  const interaction = page.locator(".mu-question-interaction");
  await expect(interaction).toContainText("需要你回答");
  await expect(interaction.locator(".mu-tool-execution")).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await interaction.screenshot({
    path: "test-results/question-waiting-card.png",
  });
  await page.screenshot({
    path: "test-results/question-waiting.png",
    fullPage: true,
  });
  await interaction.getByRole("radio", { name: /本地运行/ }).click();
  await interaction
    .getByRole("checkbox", { name: "添加待办", exact: true })
    .click();
  await interaction
    .getByRole("checkbox", { name: "标记完成", exact: true })
    .click();
  await interaction
    .getByRole("textbox", { name: "Describe in your own words", exact: true })
    .fill("支持快捷键");
  await interaction.getByRole("button", { name: /Continue/ }).click();
  await interaction.getByRole("button", { name: /Skip/ }).click();
  await expect(interaction.getByRole("alert")).toContainText("回答已保留");
  await interaction.getByRole("button", { name: /Skip/ }).click();
  await expect(interaction).toHaveAttribute("data-status", "answered");
  await expect(interaction.locator(".mu-reference-ask")).toHaveCount(0);
  const summary = interaction.locator(".mu-question-answers > summary");
  await expect(summary).toContainText("已回答 2 个问题");
  await expect(interaction.locator(".mu-question-answers")).not.toHaveAttribute(
    "open",
  );
  await summary.click();
  await expect(interaction.locator("li")).toHaveCount(3);
  await expect(interaction.locator("li").nth(0)).toContainText("本地运行");
  await expect(interaction.locator("li").nth(1)).toContainText(
    "添加待办、标记完成",
  );
  await expect(interaction.locator("li").nth(1)).toContainText("支持快捷键");
  await expect(interaction.locator("li").nth(2)).toContainText("已跳过");
  await expect(
    interaction.getByRole("button", { name: /Back|Skip/ }),
  ).toHaveCount(0);
  await interaction.screenshot({
    path: "test-results/question-answers-card.png",
  });
  const todos = page.locator(".mu-reference-todo");
  await todos.locator(".overflow-y-auto").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await todos.screenshot({ path: "test-results/todo-four-rows.png" });
  await page.screenshot({
    path: "test-results/question-answered.png",
    fullPage: true,
  });
  await interaction.locator(".mu-question-call-details > summary").click();
  await expect(
    interaction.locator(".mu-question-call-details pre"),
  ).toHaveCount(2);
});

test("todo viewport holds four rows and cancellation removes all question controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/question-interaction.html");
  const viewport = page.locator(".mu-reference-todo .overflow-y-auto");
  await expect(viewport).toHaveCSS("max-height", "152px");
  expect(
    await viewport.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);
  const header = page.locator(".mu-reference-todo button");
  await expect(header).toContainText("实现计划");
  await page.getByRole("button", { name: "模拟取消" }).click();
  await expect(page.locator(".mu-question-interaction")).toContainText(
    "问答已取消",
  );
  await expect(page.locator(".mu-reference-ask")).toHaveCount(0);
  await page.getByRole("button", { name: "切换主题" }).click();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "test-results/question-cancelled-mobile.png",
    fullPage: true,
  });
});
