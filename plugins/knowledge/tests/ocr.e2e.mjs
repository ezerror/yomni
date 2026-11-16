import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { localOcr } from "../src/ocr.ts";

const run = promisify(execFile), root = await mkdtemp(join(tmpdir(), "yomni-knowledge-ocr-"));
try {
  const fixture = String.raw`
from PIL import Image, ImageDraw, ImageFont
import pymupdf, sys
root = sys.argv[1]
image = Image.new('RGB', (1000, 250), 'white')
ImageDraw.Draw(image).text((30, 50), 'OCR TEST 123', font=ImageFont.truetype('arial.ttf', 90), fill='black')
image.save(root + '/scan.png')
with pymupdf.open() as doc:
    page = doc.new_page(width=600, height=300)
    page.insert_text((40, 80), 'native page text', fontsize=20)
    page = doc.new_page(width=600, height=300)
    page.insert_image(page.rect, filename=root + '/scan.png')
    doc.save(root + '/scan.pdf')
`;
  await run("uv", ["run", "--no-project", "--python", "3.12", "--with", "rapidocr==3.10.0", "--with", "onnxruntime==1.31.1", "--with", "pymupdf==2.0", "python", "-c", fixture, root], { windowsHide: true, timeout: 900_000 });
  const image = await localOcr(join(root, "scan.png"), "scan.png");
  assert.match(image.content, /OCR[\s\S]*TEST[\s\S]*123/i);
  assert.equal(image.sections[0].label, "图片");
  await copyFile(join(root, "scan.pdf"), join(root, "upload.part"));
  const pdf = await localOcr(join(root, "upload.part"), "scan.pdf");
  assert.match(pdf.content, /native page text/);
  assert.match(pdf.content, /OCR[\s\S]*TEST[\s\S]*123/i);
  assert.deepEqual(pdf.sections.map((section) => section.label), ["第 1 页", "第 2 页"]);
  console.log("PASS: real local ONNX OCR recognizes an image and mixed text/scanned PDF pages with locations");
} finally { await rm(root, { recursive: true, force: true }); }
