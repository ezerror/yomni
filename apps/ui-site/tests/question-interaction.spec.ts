import { expect, test } from "@playwright/test";

test("question fills its container and preserves the original card after completion", async ({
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
  await expect(interaction.locator(".yomni-reference-ask")).toHaveCount(1);
  await expect(interaction.locator(".yomni-question-call-details")).toHaveCount(
    0,
  );
  const receipt = interaction.getByRole("button", { name: "已回答 2 个问题" });
  await expect(receipt).toHaveAttribute("aria-expanded", "false");
  await receipt.click();
  const card = interaction.locator(".yomni-reference-ask > div");
  await expect(card).toHaveAttribute("inert", "");
  await expect(interaction.locator(".yomni-question-muted")).toHaveCount(0);
  for (const label of ["上一题", "跳过", "继续"])
    await expect(card.getByText(label, { exact: true })).not.toBeVisible();
  await interaction.getByRole("button", { name: "上一题" }).click();
  await expect(interaction).toContainText("需要支持哪些功能？");
  await expect(card.locator("textarea")).toHaveValue("支持快捷键");
  await expect(
    card.locator(
      "[data-fluid-hover-index][role='checkbox'][aria-checked='true']",
    ),
  ).toHaveCount(2);
  await interaction.getByRole("button", { name: "上一题" }).click();
  await expect(
    card.locator("[data-fluid-hover-index][role='radio'][aria-checked='true']"),
  ).toContainText("本地运行");
  const savedSelection = await card
    .locator("[data-fluid-hover-index][role='radio'][aria-checked='true']")
    .textContent();
  await page.keyboard.press("2");
  await expect(
    card.locator("[data-fluid-hover-index][role='radio'][aria-checked='true']"),
  ).toHaveText(savedSelection!);
  const review = interaction.locator(".yomni-question-readonly");
  await review.click({ position: { x: 10, y: 10 } });
  await page.keyboard.press("ArrowRight");
  await expect(interaction).toContainText("需要支持哪些功能？");
  await page.keyboard.press("ArrowLeft");
  await expect(interaction).toContainText("这个 todo 应用最终以什么形态交付？");
  await page.keyboard.press("ArrowLeft");
  await expect(
    interaction.getByRole("button", { name: "上一题" }),
  ).toBeDisabled();
  await page.getByRole("textbox", { name: "对话输入框" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(interaction).toContainText("这个 todo 应用最终以什么形态交付？");
  const navBounds = await interaction
    .locator(".yomni-question-review")
    .boundingBox();
  const cardBounds = await card.boundingBox();
  expect(navBounds!.y - cardBounds!.y).toBeLessThan(25);
  expect(
    cardBounds!.x + cardBounds!.width - navBounds!.x - navBounds!.width,
  ).toBeLessThan(25);
  const widths = await interaction.evaluate((element) => ({
    container: element.getBoundingClientRect().width,
    card: element
      .querySelector(".yomni-reference-ask > div")!
      .getBoundingClientRect().width,
  }));
  expect(widths.container).toBeGreaterThan(520);
  expect(Math.abs(widths.container - widths.card)).toBeLessThan(2);
  await interaction.screenshot({
    path: "test-results/question-answers-card.png",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await interaction.getByRole("button", { name: "下一题" }).click();
  await expect(card.locator("textarea")).toHaveValue("支持快捷键");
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
  await card.locator(".yomni-decision-receipt").click();
  await expect(card.getByText("details.txt", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "添加附件" })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "切换主题" }).click();
  await card.screenshot({
    path: "test-results/question-answer-attachments-dark.png",
    animations: "disabled",
  });
  await card.getByRole("button", { name: "上一题" }).click();
  await expect(card.getByText("features.txt", { exact: true })).toBeVisible();
  await expect(card.getByText("details.txt", { exact: true })).toHaveCount(0);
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
