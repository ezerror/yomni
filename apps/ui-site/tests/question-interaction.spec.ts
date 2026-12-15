import { expect, test } from "@playwright/test";

test("question history lists selected answers in one disclosure", async ({
  page,
}) => {
  await page.goto("/question-interaction.html");
  const interaction = page.locator(".yomni-question-interaction");
  await expect(interaction).toContainText("需要你回答");
  await expect(interaction.locator(".yomni-tool-execution")).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await interaction.screenshot({
    path: "test-results/question-waiting-card.png",
  });
  await page.screenshot({
    path: "test-results/question-waiting.png",
    fullPage: true,
  });
  await interaction.getByRole("radio", { name: /本地运行/ }).click();
  await interaction.getByRole("button", { name: "下一题" }).click();
  await interaction.getByRole("checkbox", { name: /添加待办/ }).click();
  await interaction.getByRole("checkbox", { name: /标记完成/ }).click();
  await interaction
    .getByRole("textbox", { name: "补充回答", exact: true })
    .fill("支持快捷键");
  await interaction.getByRole("button", { name: /下一题/ }).click();
  await interaction.getByRole("button", { name: /跳过/ }).click();
  await expect(interaction.getByRole("alert")).toContainText("回答已保留");
  await interaction.getByRole("button", { name: /跳过/ }).click();
  await expect(interaction).toHaveAttribute("data-status", "answered");
  const card = interaction.locator(".yomni-question-answers");
  await expect(page.locator(".yomni-tool-execution-summary").filter({hasText:"已回答 2 个问题"})).toHaveCount(1);
  await expect(interaction.locator("button, textarea, .yomni-reference-ask")).toHaveCount(0);
  await expect(page.locator(".yomni-tool-execution-raw")).toHaveCount(0);
  await expect(card.locator("dt")).toHaveCount(3);
  await expect(card.locator("dd").first()).toHaveText("本地运行");
  await expect(card.locator("dd").nth(1)).toContainText("添加待办标记完成支持快捷键");
  await expect(card.locator("dd").last()).toHaveText("已跳过");
  await expect(card).not.toContainText("部署网站");
  await expect(card).not.toContainText("删除待办");
  await interaction.screenshot({
    path: "test-results/question-answers-card.png",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await expect(card).toContainText("支持快捷键");
  await page.getByRole("button", { name: "切换主题" }).click();
  await interaction.screenshot({
    path: "test-results/question-answers-mobile-dark.png",
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const todos = page.locator(".yomni-reference-todo");
  await todos.locator(".overflow-y-auto").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await todos.screenshot({ path: "test-results/todo-four-rows.png" });
  await page.screenshot({
    path: "test-results/question-answered.png",
    fullPage: true,
  });
});

test("todo viewport holds four rows and cancellation removes all question controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/question-interaction.html");
  const viewport = page.locator(".yomni-reference-todo .overflow-y-auto");
  await expect(viewport).toHaveCSS("max-height", "152px");
  expect(
    await viewport.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);
  const header = page.locator(".yomni-reference-todo button");
  await expect(header).toContainText("实现计划");
  await page.getByRole("button", { name: "模拟取消" }).click();
  await expect(page.locator(".yomni-question-interaction")).toContainText(
    "问答已取消",
  );
  await expect(page.locator(".yomni-reference-ask")).toHaveCount(0);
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

test("keeps each attachment with its question through navigation, retry and read-only history", async ({
  page,
}) => {
  await page.goto("/question-interaction.html?attachments");
  const card = page.locator(".yomni-question-interaction");
  await card.getByRole("radio", { name: /本地运行/ }).click();
  await card.getByRole("button", { name: "下一题" }).click();
  const add = card.getByRole("button", { name: "添加附件" });
  await add.click();
  await expect(card.getByText("features.txt", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "移除 features.txt" }).click();
  await expect(card.getByText("features.txt", { exact: true })).toHaveCount(0);
  await add.click();
  await card.getByRole("textbox").fill("Extra context");
  await card.getByRole("button", { name: /下一题/ }).click();
  await expect(card.getByText("features.txt", { exact: true })).toHaveCount(0);
  await add.click();
  await card.getByRole("button", { name: /上一题/ }).click();
  await expect(card.getByText("features.txt", { exact: true })).toBeVisible();
  await expect(card.getByRole("textbox")).toHaveValue("Extra context");
  await card.getByRole("button", { name: /下一题/ }).click();
  await card.getByRole("button", { name: /提交回答/ }).click();
  await expect(card.getByRole("alert")).toContainText("回答已保留");
  await card.getByRole("button", { name: /提交回答/ }).click();
  await expect(card).toHaveAttribute("data-status", "answered");
  await expect(card.locator(".yomni-decision-receipt")).toHaveCount(0);
  await expect(card.getByText("details.txt", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "添加附件" })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "切换主题" }).click();
  await card.screenshot({
    path: "test-results/question-answer-attachments-dark.png",
    animations: "disabled",
  });
  await expect(card.locator("dd").nth(1)).toContainText("features.txt");
  await expect(card.locator("dd").last()).toContainText("details.txt");
});

test("narrow approval reviews files independently and keeps the selected preview while parked", async ({page}) => {
  await page.setViewportSize({width:390,height:760});
  await page.goto("/question-interaction.html?approvals");
  await page.getByRole("button",{name:"Review",exact:true}).click();
  await expect(page.locator(".yomni-step-preview p")).toHaveText("Check both changes");
  await expect(page.locator(".yomni-review-file")).toHaveCount(2);
  await expect(page.locator(".yomni-agent-diff-lines")).toHaveCount(1);
  await page.getByRole("button",{name:/search.ts/}).click();
  await page.getByRole("button",{name:"After",exact:true}).click();
  await expect(page.locator(".yomni-diff-after")).toHaveText("find(title, content)");
  await page.keyboard.press("Escape");
  await page.locator(".yomni-decision-resume").click();
  await expect(page.locator(".yomni-diff-after")).toBeVisible();
  await expect(page.locator(".yomni-decision footer button")).toHaveCount(3);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:"test-results/decision-review.png",animations:"disabled"});
  await page.getByRole("button",{name:"Always allow",exact:true}).click();
  await expect(page.getByRole("status")).toHaveText("Remembered");
});
