import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startKnowledgeUi } from "./ui-harness.mjs";

const fixture = await mkdtemp(join(tmpdir(), "yomni-drive-interactions-"));
const folder = join(fixture, "Upload pack");
await mkdir(join(folder, "Nested"), { recursive: true });
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6kC8AAAAASUVORK5CYII=",
  "base64",
);
await writeFile(join(folder, "photo.png"), png);
await writeFile(
  join(folder, "Nested", "guide.md"),
  "# Folder upload\n\nNested content can be indexed.",
);
const h = await startKnowledgeUi(
  async ({ act }) => {
    await act("createLibrary", { area: "project", name: "Product files" });
    for (const title of ["Alpha.md", "Beta.md", "Gamma.md"])
      await act("import", {
        title,
        content: "# " + title + "\n\nDrive interaction review.",
      });
    await act("setModel", "example/vector");
  },
  { locale: "en" },
);
const { page } = h;
const row = (name) => page.getByRole("row", { name, exact: true });
const screenshot = async (name) => {
  await page.waitForTimeout(300);
  await page.screenshot({
    path: `artifacts/cue236/drive-interactions-${name}.png`,
    animations: "disabled",
  });
};
try {
  await expect(
    page.getByRole("grid", { name: "Files", exact: true }),
  ).toBeVisible();
  await row("Alpha.md").click();
  await row("Beta.md").click({ modifiers: ["Control"] });
  await row("Alpha.md").click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Rename", exact: true }),
  ).toHaveCount(0);
  await screenshot("bulk-menu-light");
  await page
    .getByRole("menuitem", { name: "Delete Delete", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Delete selected items",
    exact: true,
  });
  await expect(dialog).toContainText("Alpha.md");
  await expect(dialog).toContainText("Beta.md");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row("Alpha.md")).toHaveCount(0);
  await expect(row("Beta.md")).toHaveCount(0);
  await expect(row("Gamma.md")).toBeVisible();
  for (const title of ["Delta.md", "Epsilon.md"])
    await h.act("import", { title, content: "Marquee selection content" });
  await page.getByRole("button", { name: "Grid view", exact: true }).click();
  const bounds = await page.locator(".yomni-library-file-items").boundingBox();
  const cards = await page
    .locator(".yomni-library-file-entry")
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const r = node.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      }),
    );
  const bottom = Math.max(...cards.map((r) => r.bottom));
  await page.mouse.move(bounds.x + 1, bottom + 16);
  await page.mouse.down();
  await page.waitForTimeout(250);
  await page.mouse.move(
    Math.max(...cards.map((r) => r.right)) + 2,
    Math.min(...cards.map((r) => r.top)) + 5,
    { steps: 12 },
  );
  await expect(
    page.locator(".yomni-library-file-entry[aria-selected=true]"),
  ).toHaveCount(3);
  await screenshot("marquee-light");
  await page.mouse.up();
  await expect(
    page.locator(".yomni-library-file-entry[aria-selected=true]"),
  ).toHaveCount(3);
  // Right-clicking an unselected item replaces, rather than reuses, the old selection.
  await page.keyboard.press("Escape");
  await row("Gamma.md").click();
  await row("Delta.md").click({ button: "right" });
  await expect(
    page.locator(".yomni-library-file-entry[aria-selected=true]"),
  ).toHaveCount(1);
  await expect(row("Delta.md")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await page.mouse.click(bounds.x + bounds.width - 16, bottom + 30, {
    button: "right",
  });
  await expect(
    page.getByRole("menuitem", { name: "Upload files", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Upload folder", exact: true }),
  ).toBeVisible();
  await screenshot("blank-menu-light");
  const chooser = page.waitForEvent("filechooser");
  await page
    .getByRole("menuitem", { name: "Upload folder", exact: true })
    .click();
  await (await chooser).setFiles(folder);
  await expect(row("Upload pack")).toBeVisible();
  await row("Upload pack").dblclick();
  await expect(row("Nested")).toBeVisible();
  await expect(row("photo.png")).toContainText("No indexable text");
  const state = (await h.snapshot()).view.data;
  const photo = state.documents.find((doc) => doc.title === "photo.png");
  assert(photo);
  const selected = await h.act("select", photo.id);
  assert.equal(selected.selected.content, "");
  assert.equal(selected.selected.original.size, png.length);
  const original = await h.act("originalRead", { id: photo.id, offset: 0 });
  assert.deepEqual(Buffer.from(original.transfer.data, "base64"), png);
  assert.equal(state.vector.documents[photo.id].status, "empty");
  const nested = state.folders.find((folder) => folder.name === "Nested");
  assert.equal(
    state.documents.find((doc) => doc.title === "guide.md").folderId,
    nested.id,
  );
  await page.locator("input[type=file]:not([webkitdirectory])").setInputFiles([
    {
      name: "archive.bin",
      mimeType: "application/octet-stream",
      buffer: Buffer.from([0, 255, 1]),
    },
    { name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) },
  ]);
  await expect(row("archive.bin")).toContainText("No indexable text");
  await expect(row("empty.txt")).toContainText("No indexable text");
  await h.setTheme("dark");
  await screenshot("folder-upload-dark");
  await row("Nested").dblclick();
  await expect(row("guide.md")).toBeVisible();
  await row("guide.md").dblclick();
  await expect(page.locator(".bn-editor[contenteditable=true]")).toBeVisible();
  await page.locator(".bn-editor").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  await expect(
    page.getByText("Heading 1", { exact: true }).first(),
  ).toBeVisible();
  await screenshot("editor-english-dark");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Back to files", exact: true })
    .click();
  await h.setLocale("zh-CN");
  await expect(
    page.getByRole("grid", { name: "文件列表", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "网格视图", exact: true }),
  ).toBeVisible();
  await row("guide.md").focus();
  await page.keyboard.press("F2");
  await page
    .getByRole("textbox", { name: "文档名称", exact: true })
    .fill("Renamed.md");
  await page
    .getByRole("textbox", { name: "文档名称", exact: true })
    .press("Enter");
  await expect(row("Renamed.md")).toBeVisible();
  await row("Renamed.md").focus();
  await page.keyboard.press("Shift+F10");
  await expect(
    page.getByRole("menuitem", { name: "打开 Enter", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row("Renamed.md")).toBeFocused();
  await row("Renamed.md").focus();
  await page.keyboard.press("Delete");
  await expect(
    page.getByRole("dialog", { name: "删除所选项目", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await screenshot("chinese-dark");
  assert.deepEqual(h.errors, []);
  console.log(
    "PASS: English UI, selection-aware context deletion, blank menus, marquee, nested folder upload, OCR-off originals and English editor",
  );
} finally {
  await h.close();
  assert(
    resolve(fixture).startsWith(resolve(tmpdir(), "yomni-drive-interactions-")),
  );
  await rm(fixture, { recursive: true, force: true });
}
