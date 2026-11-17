import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startDesktop } from "./desktop-harness.mjs";

const h = await startDesktop();
const { page } = h;
const row = (name) => page.getByRole("row", { name, exact: true });
try {
  await h.open();
  await h.act("createLibrary", { area: "project", name: "产品资料" });
  await h.act("createFolder", { name: "归档" });
  for (const title of ["产品说明.md", "发布清单.md", "设计规范.md"])
    await h.act("import", {
      title,
      content: "# 文档\n\n实际宿主网盘交互验收。",
    });
  await h.act("setModel", h.embedding.id + "/embedding-test");
  await h.setTheme("light");
  await row("产品说明.md").click();
  await row("发布清单.md").click({ modifiers: ["Control"] });
  await row("产品说明.md").click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "重命名", exact: true }),
  ).toHaveCount(0);
  await h.capture("drive-bulk-context-light");
  await page.getByRole("menuitem", { name: "移动到…", exact: true }).click();
  await page.getByRole("combobox", { name: "目标文件夹", exact: true }).click();
  await page.getByRole("option", { name: "归档", exact: true }).click();
  await page
    .getByRole("dialog", { name: "移动所选项目", exact: true })
    .getByRole("button", { name: "移动", exact: true })
    .click();
  await expect(row("产品说明.md")).toHaveCount(0);
  await page.getByRole("button", { name: "网格视图", exact: true }).click();
  const bounds = await page.locator(".yomni-library-file-items").boundingBox();
  const cards = await page
    .locator(".yomni-library-file-entry")
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const r = node.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      }),
    );
  await page.mouse.move(
    bounds.x + 1,
    Math.max(...cards.map((r) => r.bottom)) + 16,
  );
  await page.mouse.down();
  await page.mouse.move(
    Math.max(...cards.map((r) => r.right)) + 2,
    Math.min(...cards.map((r) => r.top)) + 5,
    { steps: 12 },
  );
  await expect(
    page.locator(".yomni-library-file-entry[aria-selected=true]"),
  ).toHaveCount(2);
  await h.capture("drive-marquee-light");
  await page.mouse.up();
  await page.mouse.click(bounds.x + bounds.width - 18, bounds.y + 220, {
    button: "right",
  });
  await expect(
    page.getByRole("menuitem", { name: "上传文件夹", exact: true }),
  ).toBeVisible();
  await h.capture("drive-blank-context-light");
  await page.keyboard.press("Escape");
  const pack = join(h.data, "上传资料");
  await mkdir(join(pack, "嵌套目录"), { recursive: true });
  await writeFile(
    join(pack, "嵌套目录", "参考.md"),
    "# 参考\n\n文件夹层级正常保留。",
  );
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6kC8AAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(join(pack, "图片.png"), png);
  await page.locator("input[type=file][webkitdirectory]").setInputFiles(pack);
  await expect(row("上传资料")).toBeVisible();
  await row("上传资料").dblclick();
  await expect(row("图片.png")).toContainText("无可索引内容");
  const state = await h.state();
  assert.equal(
    state.documents.find((doc) => doc.title === "参考.md").folderId,
    state.folders.find((folder) => folder.name === "嵌套目录").id,
  );
  await h.setTheme("dark");
  await h.capture("drive-original-only-dark");
  await row("嵌套目录").dblclick();
  await row("参考.md").click();
  await page.keyboard.press("F2");
  await page
    .getByRole("textbox", { name: "文档名称", exact: true })
    .fill("更新参考.md");
  await page
    .getByRole("textbox", { name: "文档名称", exact: true })
    .press("Enter");
  await expect(row("更新参考.md")).toBeVisible();
  await row("更新参考.md").focus();
  await page.keyboard.press("Shift+F10");
  await expect(
    page.getByRole("menuitem", { name: "打开 Enter", exact: true }),
  ).toBeFocused();
  await h.capture("drive-keyboard-context-dark");
  await page.keyboard.press("Escape");
  await row("更新参考.md").focus();
  await page.keyboard.press("Delete");
  await page
    .getByRole("dialog", { name: "删除所选项目", exact: true })
    .getByRole("button", { name: "删除", exact: true })
    .click();
  await expect(row("更新参考.md")).toHaveCount(0);
  assert.equal(
    await h.app.evaluate(
      ({ webContents }) =>
        webContents
          .getAllWebContents()
          .filter((wc) => wc.getURL().startsWith("yomni-plugin-ui://")).length,
    ),
    0,
  );
  console.log(
    "PASS: real host bulk context move, marquee, blank menu, OCR-off folder upload, F2/Shift+F10/Delete, themes and screenshots",
  );
} finally {
  await h.close();
}
