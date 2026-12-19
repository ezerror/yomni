import { expect } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import * as XLSX from "xlsx";
import { startKnowledgeUi } from "./ui-harness.mjs";
import { testPdf } from "./document-samples.mjs";

const h = await startKnowledgeUi(async ({ act }) => {
  await act("createLibrary", { area: "project", name: "Test files" });
});
const { page } = h;
const opened = [];
page.on("request", (request) => {
  const path = new URL(request.url()).pathname;
  if (/^\/(?:\w+-reader|pdf\.worker)\.js$/.test(path)) opened.push(path);
});
async function upload(name, buffer, marker) {
  await expect(
    page.getByRole("button", { name: "上传", exact: true }),
  ).toBeEnabled();
  await page.getByLabel("上传文件", { exact: true }).setInputFiles({
    name,
    mimeType: "application/octet-stream",
    buffer,
  });
  await page.getByRole("row", { name, exact: true }).dblclick();
  await expect(page.locator(".bn-editor")).toBeVisible();
  await expect
    .poll(async () => (await h.snapshot()).view.data.selected?.content)
    .toContain(marker);
}
const back = () =>
  page.getByRole("button", { name: "返回文件", exact: true }).click();

try {
  await upload("short.md", Buffer.from("Small note"), "Small note");
  await back();
  expect(opened).toEqual([]);

  const sheet = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    sheet,
    XLSX.utils.aoa_to_sheet([["Sheet marker"]]),
    "Rows",
  );
  await upload(
    "budget.xlsx",
    XLSX.write(sheet, { type: "buffer", bookType: "xlsx" }),
    "Sheet marker",
  );
  await back();
  await upload(
    "data.csv",
    Buffer.from("First,Second\nCSV marker,10"),
    "CSV marker",
  );
  await back();
  expect(opened).toEqual(["/sheet-reader.js"]);

  const document = zipSync({
    "word/document.xml": strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word marker</w:t></w:r></w:p></w:body></w:document>',
    ),
  });
  await upload("letter.docx", Buffer.from(document), "Word marker");
  await back();
  expect(opened).toEqual(["/sheet-reader.js", "/word-reader.js"]);

  await upload("report.pdf", testPdf(), "ContextHostPDF");
  await page.getByRole("button", { name: "文档操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "预览原文件", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("1 / 1");
  const painted = await page
    .locator(".knowledge-pdf-preview canvas")
    .evaluate((canvas) => {
      const { data } = canvas
        .getContext("2d")
        .getImageData(0, 0, canvas.width, canvas.height);
      return data.some((v, i) => i % 4 === 0 && v < 128 && data[i + 3] > 0);
    });
  expect(painted).toBe(true);
  expect(opened.sort()).toEqual([
    "/pdf-reader.js",
    "/pdf.worker.js",
    "/sheet-reader.js",
    "/word-reader.js",
  ]);
  expect(h.errors).toEqual([]);
  console.log(
    "PASS: format-specific readers, sheet reuse and rendered PDF text",
  );
} finally {
  await h.close();
}
