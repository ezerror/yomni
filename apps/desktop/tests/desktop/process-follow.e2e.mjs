import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const data = await mkdtemp(join(tmpdir(), "yomni-process-follow-"));
await mkdir(join(data, "plugins"));
await mkdir(join(data, "sessions", "conversations"), { recursive: true });
const id = randomUUID(),
  runId = randomUUID(),
  now = new Date().toISOString();
const conversation = {
  id,
  projectId: "default",
  title: "Follow test",
  createdAt: now,
  updatedAt: now,
  messages: [
    {
      id: randomUUID(),
      role: "user",
      content: "Test process display",
      createdAt: now,
    },
  ],
};
await writeFile(
  join(data, "sessions", "conversations", `${id}.json`),
  JSON.stringify(conversation),
);
await writeFile(
  join(data, "sessions", "index.json"),
  JSON.stringify([conversation]),
);
const app = await electron.launch({
  args: ["--disable-gpu", resolve("tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    YOMNI_TEST_DATA: data,
    YOMNI_PLUGINS_DIR: join(data, "plugins"),
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  const page = await app.firstWindow();
  await page.locator(".conversation").first().click();
  const send = (event) =>
    app.evaluate(
      ({ BrowserWindow }, value) =>
        BrowserWindow.getAllWindows()
          .find((window) => window.webContents.getURL().includes("index.html"))
          .webContents.send("runs:event", value),
      { sessionId: id, runId, ...event },
    );
  await send({ type: "run.started" });
  await send({ type: "model.thinking.delta", delta: "First reasoning" });
  const thought = page.locator(".yomni-agent-reasoning > button");
  await expect(thought.last()).toHaveAttribute("aria-expanded", "false");
  await send({ type: "model.text.delta", delta: "I will search the news." });
  await expect(page.locator(".yomni-agent-activity-toggle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await send({
    type: "run.step.saved",
    messages: [
      {
        id: "first",
        role: "assistant",
        thinking: "First reasoning",
        content: "",
        phase: "commentary",
        createdAt: now,
      },
    ],
  });
  const call = { id: "tool1", name: "fixture_tool", input: {} };
  await send({ type: "tool.started", call });
  await expect(page.locator(".yomni-agent-activity-toggle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  const firstGroup = page.locator(".yomni-agent-tool-group-toggle").last();
  await expect(firstGroup).toHaveAttribute("aria-expanded", "false");
  await firstGroup.click();
  await expect(firstGroup).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.locator(".yomni-tool-execution-summary").last(),
  ).toHaveAttribute("aria-expanded", "false");
  await expect(thought.first()).toHaveAttribute("aria-expanded", "false");
  await send({
    type: "tool.finished",
    message: {
      id: "result1",
      role: "tool",
      toolCallId: "tool1",
      content: "Completed",
      createdAt: now,
    },
  });
  await expect(
    page.locator(".yomni-tool-execution-summary").last(),
  ).toHaveAttribute("aria-expanded", "false");
  await send({
    type: "run.step.saved",
    messages: [
      {
        id: "tools",
        role: "assistant",
        content: "",
        toolCalls: [call],
        createdAt: now,
      },
      {
        id: "result1",
        role: "tool",
        toolCallId: "tool1",
        content: "Completed",
        createdAt: now,
      },
    ],
  });
  await send({ type: "model.thinking.delta", delta: "Second reasoning" });
  await expect(thought.last()).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".yomni-agent-tool-group-toggle").last()).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  // Manual review of an older thought must win over subsequent updates and completion.
  await thought.first().click();
  await expect(thought.first()).toHaveAttribute("aria-expanded", "true");
  await page.locator(".yomni-agent-tool-group-toggle").last().click();
  await expect(page.locator(".yomni-agent-tool-group-toggle").last()).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await page.locator(".yomni-agent-tool-group-toggle").last().click();
  await expect(page.locator(".yomni-agent-tool-group-toggle").last()).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  const toolToggle = page.locator(".yomni-tool-execution-summary").last();
  if ((await toolToggle.getAttribute("aria-expanded")) === "true")
    await toolToggle.click();
  await toolToggle.click();
  await expect(toolToggle).toHaveAttribute("aria-expanded", "true");
  await send({
    type: "model.text.delta",
    delta:
      "Final answer\n\n" +
      Array.from({ length: 80 }, (_, index) => `Line ${index}`).join("\n\n"),
  });
  await expect(page.locator(".yomni-agent-activity-toggle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(thought.first()).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".yomni-agent-tool-group-toggle").last()).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(toolToggle).toHaveAttribute("aria-expanded", "true");
  // Keep persisted fixtures in sync so completion refresh does not discard the turn.
  conversation.messages.push({
    id: "first",
    role: "assistant",
    thinking: "First reasoning",
    content: "",
    phase: "commentary",
    createdAt: now,
  });
  for (let index = 0; index < 8; index++)
    conversation.messages.push(
      {
        id: `step-${index}`,
        role: "assistant",
        thinking: `检查第 ${index + 1} 个步骤`,
        content: `步骤 ${index + 1}：检查项目文件，然后继续处理。`,
        toolCalls: [
          {
            id: `call-${index}`,
            name: "fixture_tool",
            input: { path: `file-${index}.ts` },
          },
        ],
        createdAt: now,
      },
      {
        id: `result-${index}`,
        role: "tool",
        toolCallId: `call-${index}`,
        content: "Completed",
        createdAt: now,
      },
    );
  conversation.messages.push({
    id: "final",
    role: "assistant",
    content: "Final answer",
    createdAt: now,
  });
  await writeFile(
    join(data, "sessions", "conversations", `${id}.json`),
    JSON.stringify(conversation),
  );
  await send({ type: "run.completed" });
  await expect(page.locator(".yomni-agent-activity-toggle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(thought.first()).toHaveAttribute("aria-expanded", "true");
  // A fresh turn follows new output to the actual bottom, including height changes.
  await page.reload();
  await page.locator(".conversation").first().click();
  await send({ type: "run.started" });
  await send({
    type: "model.text.delta",
    delta:
      "Long reply\n\n" +
      Array.from({ length: 100 }, (_, index) => `Output ${index}`).join("\n\n"),
  });
  await expect
    .poll(() =>
      page
        .locator(".messages")
        .evaluate(
          (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
        ),
    )
    .toBeLessThan(5);
  await page.locator(".messages").hover();
  await page.mouse.wheel(0, -500);
  const before = await page
    .locator(".messages")
    .evaluate((node) => node.scrollTop);
  await send({ type: "model.text.delta", delta: "\n\nMore output" });
  await expect
    .poll(() => page.locator(".messages").evaluate((node) => node.scrollTop))
    .toBeLessThan(before + 10);
  await expect(page.locator(".process-group-toggle")).toHaveCount(0);
  if (
    (await page
      .locator(".yomni-agent-activity-toggle")
      .getAttribute("aria-expanded")) === "false"
  )
    await page.locator(".yomni-agent-activity-toggle").click();
  await expect(page.locator(".yomni-agent-activity-viewport")).toHaveAttribute(
    "data-overflow",
    "expanded",
  );
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page.locator("summary").filter({ hasText: "高级设置" }).click();
  const expansion = page.getByRole("combobox", {
    name: "执行过程展开方式",
    exact: true,
  });
  await expansion.click();
  await page
    .getByRole("option", { name: "固定区域内滚动", exact: true })
    .click();
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  if (
    (await page
      .locator(".yomni-agent-activity-toggle")
      .getAttribute("aria-expanded")) === "false"
  )
    await page.locator(".yomni-agent-activity-toggle").click();
  await expect(page.locator(".yomni-agent-activity-viewport")).toHaveAttribute(
    "data-overflow",
    "scroll",
  );
  await expect
    .poll(() =>
      page
        .locator(".yomni-agent-activity-viewport")
        .evaluate((node) => node.clientHeight),
    )
    .toBeLessThan(281);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page.locator("summary").filter({ hasText: "高级设置" }).click();
  await expansion.click();
  await page
    .getByRole("option", { name: "完整展开，与正文连续", exact: true })
    .click();
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  if (
    (await page
      .locator(".yomni-agent-activity-toggle")
      .getAttribute("aria-expanded")) === "false"
  )
    await page.locator(".yomni-agent-activity-toggle").click();
  await expect(page.locator(".yomni-agent-activity-viewport")).toHaveAttribute(
    "data-overflow",
    "expanded",
  );
  await expect
    .poll(() =>
      page
        .locator(".yomni-agent-activity-viewport")
        .evaluate(
          (node) => node.parentElement.clientHeight - node.scrollHeight,
        ),
    )
    .toBeGreaterThan(-2);
  await expect
    .poll(() =>
      page
        .locator(".yomni-agent-activity-viewport")
        .evaluate((node) => node.clientHeight),
    )
    .toBeGreaterThan(500);
  const screenshotDirectory = resolve("artifacts/desktop/process-presentation");
  await mkdir(screenshotDirectory, { recursive: true });
  await page.locator(".messages").evaluate((node) => {
    node.scrollTop = 0;
  });
  await page.screenshot({ path: join(screenshotDirectory, "standard.png") });
  const rail = page.getByRole("navigation", { name: "消息导航", exact: true });
  await expect(rail).toHaveCount(0);
  await page.locator(".yomni-message-scroller-content").evaluate((node) => {
    for (let index = 0; index < 5; index++) {
      for (const role of ["user", "assistant"]) {
        const row = document.createElement("article");
        row.dataset.messageId = `navigation-${role}-${index}`;
        row.dataset.messageRole = role;
        row.textContent = `${role} navigation fixture ${index}`;
        node.append(row);
      }
    }
  });
  await expect(rail).toBeVisible();
  const ticks = rail.getByRole("button");
  await expect(ticks).toHaveCount(6);
  await ticks.first().hover();
  await expect(page.locator(".yomni-message-scroller-preview")).toContainText(
    "Test process display",
  );
  await expect(page.locator(".yomni-message-scroller-preview")).toContainText(
    "Long reply",
  );
  await ticks.first().click();
  await expect
    .poll(() => page.locator(".messages").evaluate((node) => node.scrollTop))
    .toBeLessThan(100);
  await page.locator(".yomni-agent-activity-toggle").click();
  await expect(rail).toBeVisible();
  await expect(ticks).toHaveCount(6);
  await expect
    .poll(() =>
      page
        .locator(".yomni-agent-activity-viewport")
        .evaluate((node) => node.parentElement.getBoundingClientRect().height),
    )
    .toBeLessThan(1);
  await page.locator(".yomni-message-scroller-content").evaluate((node) => {
    for (let index = 0; index < 194; index++) {
      for (const role of ["user", "assistant"]) {
        const row = document.createElement("article");
        row.dataset.messageId = `long-navigation-${role}-${index}`;
        row.dataset.messageRole = role;
        row.style.padding = "28px 64px";
        row.textContent =
          role === "user"
            ? `第 ${index + 1} 轮：优化对话导航的样式与交互`
            : `已完成第 ${index + 1} 轮调整，保留用户消息和最终回复摘要。`;
        node.append(row);
      }
    }
  });
  await expect(ticks).toHaveCount(200);
  await expect(ticks.first()).toHaveAttribute("aria-label", /消息 1:/);
  const railViewport = rail.locator(".yomni-message-scroller-ticks");
  await expect
    .poll(() => railViewport.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(1000);
  const transcriptTop = await page
    .locator(".messages")
    .evaluate((node) => node.scrollTop);
  await railViewport.hover();
  await page.mouse.wheel(0, -10000);
  await expect
    .poll(() => railViewport.evaluate((node) => node.scrollTop))
    .toBe(0);
  assert.equal(
    await page.locator(".messages").evaluate((node) => node.scrollTop),
    transcriptTop,
  );
  await ticks.nth(32).click();
  await expect
    .poll(() =>
      page
        .locator('[data-message-id="long-navigation-user-26"]')
        .evaluate((node) =>
          Math.abs(
            node.getBoundingClientRect().top -
              document.querySelector(".messages").getBoundingClientRect().top -
              20,
          ),
        ),
    )
    .toBeLessThan(2);
  await expect
    .poll(() => rail.locator("button[data-visible]").count())
    .toBeGreaterThan(0);
  await ticks.nth(32).hover();
  const shape = await rail.evaluate((node) => {
    const buttons = Array.from(node.querySelectorAll("button"));
    const width = (index) =>
      parseFloat(getComputedStyle(buttons[index].querySelector("span")).width);
    const ticks = node.querySelector(".yomni-message-scroller-ticks");
    const tickBounds = ticks.getBoundingClientRect(),
      view = node.parentElement.getBoundingClientRect();
    return {
      peak: width(32),
      near: width(31),
      next: width(30),
      far: width(20),
      centered: Math.abs(
        (tickBounds.top + tickBounds.bottom) / 2 - (view.top + view.bottom) / 2,
      ),
      step: tickBounds.height / buttons.length,
      mask: getComputedStyle(ticks).maskImage,
    };
  });
  // Width transitions finish before checking the final peak shape.
  await expect
    .poll(() =>
      ticks
        .nth(32)
        .locator("span")
        .evaluate((node) => parseFloat(getComputedStyle(node).width)),
    )
    .toBe(20);
  assert.ok(
    shape.centered < 1 && shape.step <= 8.1 && shape.mask.includes("gradient"),
    JSON.stringify(shape),
  );
  await expect
    .poll(() =>
      ticks
        .nth(31)
        .locator("span")
        .evaluate((node) => parseFloat(getComputedStyle(node).width)),
    )
    .toBe(15);
  await expect
    .poll(() =>
      ticks
        .nth(30)
        .locator("span")
        .evaluate((node) => parseFloat(getComputedStyle(node).width)),
    )
    .toBe(11);
  await expect
    .poll(() =>
      ticks
        .nth(20)
        .locator("span")
        .evaluate((node) => parseFloat(getComputedStyle(node).width)),
    )
    .toBe(5);
  await expect(page.locator(".yomni-message-scroller-preview")).toContainText(
    "第 27 轮",
  );
  await expect(page.locator(".yomni-message-scroller-preview")).toContainText(
    "已完成第 27 轮",
  );
  await page.screenshot({
    path: join(screenshotDirectory, "message-scroller.png"),
  });
  console.log(
    "PASS: latest reasoning/tool follows, manual review survives final response/completion, bottom follows and upward scroll is preserved",
  );
} finally {
  await app.close();
}
