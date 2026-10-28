import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { startDesktop } from "./desktop-harness.mjs";

let hold = true,
  failing = true,
  goodCalls = 0;
const gates = [];
const h = await startDesktop({
  embeddingHandler: async (texts) => {
    if (hold && texts.some((text) => text.includes("LONG_DOC")))
      await new Promise((resolve) => gates.push(resolve));
    if (failing && texts.some((text) => text.includes("FAIL_DOC")))
      throw Error("offline");
    if (texts.some((text) => text.includes("good document"))) goodCalls++;
    return texts.map(() => [1, 0]);
  },
});
const { page } = h;
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await h.open();
  await h.act("createLibrary", { area: "project", name: "产品知识库" });
  await h.act("import", { title: "设计规范.md", content: "good document" });
  await h.act("import", { title: "连接异常.md", content: "FAIL_DOC" });
  await h.act("import", {
    title: "产品研究.md",
    content: Array.from(
      { length: 41 },
      (_, i) => `# 研究 ${i}\nLONG_DOC ${i}`,
    ).join("\n\n"),
  });
  await h.act("create");
  await h.act("setModel", h.embedding.id + "/embedding-test");
  await expect.poll(() => gates.length).toBe(1);
  const trigger = page.getByRole("button", {
    name: "向量索引状态",
    exact: true,
  });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: "全库索引状态", exact: true });
  await expect(panel).toBeVisible();
  gates.shift()();
  await expect.poll(() => gates.length).toBe(1);
  await expect(
    page.getByRole("row", { name: "产品研究.md", exact: true }),
  ).toContainText("20/41 分块");
  await expect(panel.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "20",
  );
  await h.setTheme("light");
  await h.capture("index-progress-light");
  await h.setTheme("dark");
  await h.capture("index-progress-dark");
  await expect(panel).toBeVisible();
  gates.shift()();
  await expect.poll(() => gates.length).toBe(1);
  gates.shift()();
  hold = false;
  await expect
    .poll(async () => (await h.state()).vector.status, { timeout: 15000 })
    .toBe("failed");
  await expect(panel).toContainText("请检查向量模型连接后重试");
  await h.capture("index-failed-dark");
  failing = false;
  await panel.getByRole("button", { name: "重试失败项", exact: true }).click();
  await expect.poll(async () => (await h.state()).vector.status).toBe("ready");
  assert.equal(goodCalls, 1);
  await expect(
    page.getByRole("row", { name: "产品研究.md", exact: true }),
  ).toContainText("41 个分块");
  await expect(
    page.getByRole("row", { name: "未命名文档.md", exact: true }),
  ).toContainText("无可索引内容");
  await h.capture("index-ready-dark");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.getByRole("button", { name: "网格视图", exact: true }).click();
  await h.capture("index-grid-dark");
  await h.setTheme("light");
  await h.capture("index-grid-light");
  const state = await h.act("createFolder", { name: "子目录" });
  await h.act(
    "openFolder",
    state.folders.find((item) => item.name === "子目录").id,
  );
  await trigger.click();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("3 / 4 篇就绪");
  await h.capture("index-subfolder-summary");
  await panel.getByRole("button", { name: "检索设置", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "检索设置", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "完成", exact: true }).click();
  await page.setViewportSize({ width: 600, height: 740 });
  await trigger.click();
  await expect(panel).toBeVisible();
  await h.capture("index-narrow");
  const bounds = await panel.boundingBox();
  assert(bounds.x >= 0 && bounds.x + bounds.width <= 600);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: actual host/model HTTP batch progress, failure retry, ready/chunks/empty, library-wide subfolder summary, keyboard, theme switching, grid and narrow popup",
  );
} finally {
  hold = false;
  for (const release of gates) release();
  await h.close();
}
