import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(`${root}/package.json`);
const { build } = require("esbuild");
const { zipSync, strToU8 } = require("fflate");
const XLSX = require("xlsx");
const { chromium } = createRequire(
  resolve(root, "../../apps/desktop/package.json"),
)("playwright");
const { frontendRaw } = await import(
  pathToFileURL(
    resolve(dirname(require.resolve("@yomni/plugin-build")), "frontend-raw.mjs"),
  ).href
);
const built = await build({
  absWorkingDir: root,
  stdin: {
    contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { DocumentPreview } from "./ui/preview/DocumentPreview";
      import { documentReaders } from "./ui/preview/document-readers";
      window.readerRequests = [];
      const readers = documentReaders({
        async readAsset(path) {
          window.readerRequests.push(path);
          const response = await fetch("/readers/" + path);
          if (!response.ok) throw new Error("Reader unavailable");
          return { bytes: new Uint8Array(await response.arrayBuffer()), mime: response.headers.get("content-type") };
        },
      });
      const root = createRoot(document.getElementById("root"));
      window.renderPreview = (kind, name, visible = true) => root.render(
        <DocumentPreview kind={kind} name={name} readers={readers}
          source={"/fixture." + name.split(".").at(-1)} visible={visible} dark={false} />
      );
      window.unmountPreview = () => root.unmount();
    `,
    resolveDir: root,
    loader: "tsx",
  },
  bundle: true,
  platform: "browser",
  format: "esm",
  write: false,
  plugins: [frontendRaw()],
  define: { "process.env.NODE_ENV": '"production"' },
});
function pdf(padding = 0) {
  const stream = "BT /F1 24 Tf 40 120 Td (PDF preview works) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  if (padding)
    objects.push(
      `<< /Length ${padding} >>\nstream\n${"x".repeat(padding)}\nendstream`,
    );
  let file = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(file));
    file += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const start = Buffer.byteLength(file);
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((x) => String(x).padStart(10, "0") + " 00000 n \n")
    .join(
      "",
    )}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(file);
}
const workbook = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(
  workbook,
  XLSX.utils.aoa_to_sheet([
    ["Label", "Value"],
    ["Browser spreadsheet", 42],
  ]),
  "Browser sheet",
);
const fixtures = {
  pdf: pdf(),
  bigpdf: pdf(48 * 1024 * 1024),
  xlsx: XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }),
  docx: zipSync({
    "[Content_Types].xml": strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    "word/document.xml": strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Browser DOCX &lt;script&gt;</w:t></w:r></w:p></w:body></w:document>',
    ),
  }),
  pptx: zipSync({
    "ppt/slides/slide1.xml": strToU8(
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><a:p><a:r><a:t>Browser PPTX preview</a:t></a:r></a:p></p:cSld></p:sld>',
    ),
  }),
};
const transfers = { ranges: [], bytes: 0, heads: 0 };
const assets = new Map();
for (const path of ["pdf-reader.js", "pdf.worker.js", "word-reader.js"])
  assets.set(path, await readFile(resolve(root, "dist/ui", path)));

const server = createServer((req, res) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'self' blob:",
  );
  if (/^\/readers\/(?:pdf-reader|pdf\.worker|word-reader)\.js$/.test(req.url)) {
    res.setHeader("Content-Type", "text/javascript");
    res.end(assets.get(req.url.split("/").at(-1)));
  } else if (req.url === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    res.end(built.outputFiles[0].contents);
  } else if (req.url.startsWith("/fixture.")) {
    const file = fixtures[req.url.split(".").at(-1)];
    const large = req.url.endsWith("bigpdf");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Disposition", "attachment");
    res.setHeader("Content-Length", file.length);
    if (req.method === "HEAD") {
      if (large) transfers.heads++;
      res.end();
      return;
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(
        file.length - 1,
        range[2] ? Number(range[2]) : file.length - 1,
      );
      res.statusCode = 206;
      res.setHeader("Content-Range", `bytes ${start}-${end}/${file.length}`);
      res.setHeader("Content-Length", end - start + 1);
      if (large) {
        transfers.ranges.push([start, end]);
        transfers.bytes += end - start + 1;
      }
      res.end(file.subarray(start, end + 1));
    } else if (large) {
      res.flushHeaders();
      let offset = 0;
      const timer = setInterval(() => {
        if (res.destroyed || offset >= file.length) {
          clearInterval(timer);
          res.end();
          return;
        }
        const next = Math.min(offset + 65536, file.length);
        transfers.bytes += next - offset;
        res.write(file.subarray(offset, next));
        offset = next;
      }, 10);
      res.on("close", () => clearInterval(timer));
    } else res.end(file);
  } else {
    res.setHeader("Content-Type", "text/html");
    res.end(
      '<html><body style="margin:0"><div id="root" style="height:700px"></div><script type="module" src="/app.js"></script></body></html>',
    );
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.workerLive = 0;
    window.blobLive = 0;
    const Original = window.Worker;
    window.Worker = class extends Original {
      constructor(...args) {
        if (window.failWorkers) throw new Error("worker disabled");
        super(...args);
        window.workerLive++;
        this.done = false;
      }
      terminate() {
        if (!this.done) {
          window.workerLive--;
          this.done = true;
        }
        super.terminate();
      }
    };
    const create = URL.createObjectURL.bind(URL),
      revoke = URL.revokeObjectURL.bind(URL);
    const urls = new Set();
    URL.createObjectURL = (...args) => {
      const u = create(...args);
      urls.add(u);
      window.blobLive = urls.size;
      return u;
    };
    URL.revokeObjectURL = (u) => {
      urls.delete(u);
      window.blobLive = urls.size;
      revoke(u);
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => typeof window.renderPreview === "function");
  await page.evaluate(() => window.renderPreview("pdf", "test.pdf", false));
  assert.deepEqual(await page.evaluate(() => window.readerRequests), []);
  await page.evaluate(() => window.renderPreview("pdf", "test.pdf"));
  await page.waitForFunction(() => {
    const c = document.querySelector("canvas");
    if (!c || !c.width) return false;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4)
      if (d[i] < 100 && d[i + 3] > 0) return true;
    return false;
  });
  assert.deepEqual(await page.evaluate(() => window.readerRequests.slice().sort()), [
    "pdf-reader.js", "pdf.worker.js",
  ]);
  assert.equal(await page.evaluate(() => window.workerLive), 1);
  console.log(
    "PASS PDF canvas contains visible text pixels; one real worker active",
  );
  await page.evaluate(() => window.renderPreview("pdf", "test.pdf", false));
  await page.waitForFunction(
    () =>
      window.workerLive === 0 &&
      window.blobLive === 0 &&
      !document.querySelector("canvas"),
  );
  console.log("PASS hiding PDF releases workers, blob URLs and canvases");
  await page.evaluate(() => window.renderPreview("pdf", "test.bigpdf"));
  await page.waitForFunction(() => {
    const c = document.querySelector("canvas");
    if (!c || !c.width) return false;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4)
      if (d[i] < 100 && d[i + 3] > 0) return true;
    return false;
  });
  assert.equal(transfers.heads, 1);
  assert.ok(transfers.ranges.length > 0);
  assert.ok(transfers.bytes < 2 * 1024 * 1024, JSON.stringify(transfers));
  console.log(
    `PASS 48 MiB PDF renders using ${transfers.ranges.length} Range requests, ${transfers.bytes} bytes served`,
  );
  await page.evaluate(() => window.renderPreview("pdf", "test.bigpdf", false));
  await page.waitForFunction(
    () =>
      window.workerLive === 0 &&
      window.blobLive === 0 &&
      !document.querySelector("canvas"),
  );
  for (const [kind, name, text] of [
    ["spreadsheet", "test.xlsx", "Browser spreadsheet"],
    ["document", "test.docx", "Browser DOCX <script>"],
    ["presentation", "test.pptx", "Browser PPTX preview"],
  ]) {
    await page.evaluate(
      ([kind, name]) => window.renderPreview(kind, name),
      [kind, name],
    );
    await page.getByText(text, { exact: true }).waitFor();
    console.log(`PASS ${name} browser rendering`);
  }
  assert.deepEqual(await page.evaluate(() => window.readerRequests.slice().sort()), [
    "pdf-reader.js", "pdf.worker.js", "word-reader.js",
  ]);
  assert.equal(await page.locator(".document-preview script").count(), 0);
  await page.evaluate(() => {
    window.failWorkers = true;
    window.renderPreview("pdf", "test.pdf");
  });
  await page.getByRole("alert").filter({ hasText: "无法预览此 PDF" }).waitFor();
  await page.evaluate(() => window.unmountPreview());
  await page.waitForFunction(
    () => window.workerLive === 0 && window.blobLive === 0,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS worker constructor failure is friendly; unmount leaks no resources; zero uncaught page errors",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
