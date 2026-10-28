import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { startKnowledgeUi } from "./ui-harness.mjs";

const gates = [];
let failing = true,
  hold = true,
  goodCalls = 0;
const h = await startKnowledgeUi(
  async ({ act }) => {
    await act("createLibrary", { area: "project", name: "产品资料" });
    await act("import", { title: "设计规范.md", content: "good document" });
    await act("import", { title: "连接异常.md", content: "FAIL_DOC" });
    await act("import", {
      title: "产品研究.md",
      content: Array.from(
        { length: 41 },
        (_, i) => `# 长文 ${i}\nLONG_DOC ${i}`,
      ).join("\n\n"),
    });
    await act("create");
  },
  {
    embed: async (_model, texts) => {
      if (texts.some((text) => text.includes("LONG_DOC")) && hold)
        await new Promise((resolve) => gates.push(resolve));
      if (texts.some((text) => text.includes("FAIL_DOC")) && failing)
        throw Error("401 fixture-secret");
      if (texts.some((text) => text.includes("good document"))) goodCalls++;
      return texts.map(() => [1, 0]);
    },
  },
);
const { page } = h;
const state = async () => (await h.snapshot()).view.data;
const capture = async (name) => {
  await page.waitForTimeout(300);
  await page.screenshot({
    path: "artifacts/cue236/index-" + name + ".png",
    animations: "disabled",
  });
};
try {
  await page.getByRole("row", { name: "设计规范.md", exact: true }).waitFor();
  await h.act("setModel", "example/vector");
  await expect.poll(() => gates.length).toBe(1);
  const trigger = page.getByRole("button", {
    name: "向量索引状态",
    exact: true,
  });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: "全库索引状态", exact: true });
  await expect(panel).toBeVisible();
  await expect(
    page.getByRole("progressbar", { name: "向量生成进度" }),
  ).toHaveAttribute("aria-valuenow", "0");
  await capture("pending-light");
  gates.shift()();
  await expect.poll(() => gates.length).toBe(1);
  await expect(
    page.getByRole("row", { name: "产品研究.md", exact: true }),
  ).toContainText("20/41 分块");
  await expect(
    page.getByRole("progressbar", { name: "向量生成进度" }),
  ).toHaveAttribute("aria-valuenow", "20");
  await capture("progress-light");
  await h.setTheme("dark");
  await capture("progress-dark");
  gates.shift()();
  await expect.poll(() => gates.length).toBe(1);
  gates.shift()();
  hold = false;
  await expect.poll(async () => (await state()).vector.status).toBe("failed");
  await expect(
    page.getByRole("row", { name: "设计规范.md", exact: true }),
  ).toContainText("就绪");
  await expect(
    page.getByRole("row", { name: "设计规范.md", exact: true }),
  ).toContainText("1 个分块");
  await expect(
    page.getByRole("row", { name: "未命名文档.md", exact: true }),
  ).toContainText("无可索引内容");
  await expect(panel).toContainText("模型认证失败");
  assert(!(await panel.innerText()).includes("fixture-secret"));
  await capture("failed-dark");
  failing = false;
  await panel
    .getByRole("button", { name: "重试 连接异常.md", exact: true })
    .click();
  await expect.poll(async () => (await state()).vector.status).toBe("ready");
  await expect(
    panel.getByRole("region", { name: "索引失败的文档" }),
  ).toBeHidden();
  await expect(
    page.getByRole("row", { name: "连接异常.md", exact: true }),
  ).toContainText("就绪");
  assert.equal(goodCalls, 1);
  await capture("ready-dark");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.getByRole("button", { name: "网格视图", exact: true }).click();
  await capture("grid-dark");
  await h.setTheme("light");
  await capture("grid-light");
  await page.getByRole("button", { name: "列表视图", exact: true }).click();
  await page.getByRole("row", { name: "设计规范.md", exact: true }).dblclick();
  await expect(page.locator(".knowledge-editor-toolbar")).toContainText(
    "已保存",
  );
  await expect(page.locator(".knowledge-editor-toolbar")).toContainText("就绪");
  await capture("editor-light");
  await page.setViewportSize({ width: 600, height: 740 });
  await trigger.click();
  await expect(panel).toBeVisible();
  await capture("narrow");
  const bounds = await panel.boundingBox();
  assert(bounds.x >= 0 && bounds.x + bounds.width <= 600);
  assert.deepEqual(h.errors, []);
  console.log(
    "PASS: real batch progress, ready/chunk count, empty, failure reason/retry, Enter/Escape, themes, grid, editor and compact summary",
  );
} finally {
  hold = false;
  for (const release of gates) release();
  await h.close();
}
