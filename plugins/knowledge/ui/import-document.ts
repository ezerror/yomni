import mammoth from "mammoth";
import { strFromU8, unzipSync } from "fflate";
import * as XLSX from "xlsx";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

type Section = { label: string; text: string };
export interface ImportedText {
  content: string;
  sections: { label: string; line: number }[];
  warning?: string;
}

function unpack(
  bytes: Uint8Array,
  select: (name: string) => boolean = () => false,
) {
  let size = 0,
    count = 0;
  return unzipSync(bytes, {
    filter(entry) {
      size += entry.originalSize;
      count++;
      if (size > 128 * 1024 * 1024 || count > 12000)
        throw new Error("文件解压内容过大");
      return select(entry.name);
    },
  });
}
function textSection(label: string, text: string): Section {
  return {
    label: label.replace(/[\r\n]/g, " ").slice(0, 120),
    text: text.replace(/\r\n?/g, "\n").trim(),
  };
}
function buildSections(sections: Section[], warning?: string): ImportedText {
  const entries = sections.filter((section) => section.text);
  if (!entries.length) throw new Error("文件没有可提取的文字");
  let content = "",
    line = 1;
  const positions: ImportedText["sections"] = [];
  for (const section of entries) {
    const text = `## ${section.label}\n\n${section.text}\n\n`;
    positions.push({ label: section.label, line });
    content += text;
    line += (text.match(/\n/g) ?? []).length;
  }
  if (content.length > 180_000)
    throw new Error("提取文字超过文档上限，请拆分文件后导入");
  return { content, sections: positions, ...(warning ? { warning } : {}) };
}
let worker: Promise<void> | undefined;
let readWorker:
  | (() => Promise<{ bytes: Uint8Array; mime: string }>)
  | undefined;
export function setPdfWorkerReader(
  read: () => Promise<{ bytes: Uint8Array; mime: string }>,
) {
  readWorker = read;
}
async function preparePdfWorker() {
  if (!worker && readWorker)
    worker = (async () => {
      const asset = await readWorker!();
      const url = URL.createObjectURL(
        new Blob([asset.bytes as BlobPart], { type: "text/javascript" }),
      );
      try {
        (
          globalThis as typeof globalThis & { pdfjsWorker?: unknown }
        ).pdfjsWorker = await import(url);
      } finally {
        URL.revokeObjectURL(url);
      }
    })().catch((error) => {
      worker = undefined;
      throw error;
    });
  await worker;
}
async function pdf(bytes: Uint8Array, locale: string): Promise<ImportedText> {
  await preparePdfWorker();
  const loading = getDocument({ data: bytes, useSystemFonts: true });
  try {
    const document = await loading.promise;
    const sections: Section[] = [];
    let empty = 0;
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const text = (await page.getTextContent()).items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ");
      if (!text.trim()) empty++;
      sections.push(
        textSection(
          locale.startsWith("zh") ? `第 ${number} 页` : `Page ${number}`,
          text,
        ),
      );
      page.cleanup();
    }
    return buildSections(
      sections,
      empty
        ? locale.startsWith("zh")
          ? `${empty} 页没有可提取的文字，可能需要 OCR。`
          : `${empty} pages have no extractable text and may need OCR.`
        : undefined,
    );
  } finally {
    await loading.destroy().catch(() => {});
  }
}
export async function renderPdfPage(
  bytes: Uint8Array,
  number: number,
  canvas: HTMLCanvasElement,
) {
  await preparePdfWorker();
  // PDF.js may transfer the input buffer; retain the caller's copy for paging.
  const loading = getDocument({ data: bytes.slice(), useSystemFonts: true });
  try {
    const document = await loading.promise;
    if (number < 1 || number > document.numPages) throw new Error("页码无效");
    const page = await document.getPage(number);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(2, 900 / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法显示页面");
    await page.render({ canvasContext: context, viewport }).promise;
    page.cleanup();
    return document.numPages;
  } finally {
    await loading.destroy().catch(() => {});
  }
}
export async function extractImportedText(
  file: File,
  locale = "en",
): Promise<ImportedText> {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const data = await file.arrayBuffer();
  const bytes = new Uint8Array(data);
  if (ext === "pdf") return pdf(bytes, locale);
  if (ext === "docx") {
    unpack(bytes);
    return buildSections([
      textSection(
        locale.startsWith("zh") ? "文档" : "Document",
        (await mammoth.extractRawText({ arrayBuffer: data })).value,
      ),
    ]);
  }
  if (ext === "pptx") {
    const files = unpack(bytes, (name) =>
      /^ppt\/slides\/slide\d+\.xml$/.test(name),
    );
    const names = Object.keys(files).sort(
      (a, b) =>
        Number(a.match(/slide(\d+)/)?.[1]) - Number(b.match(/slide(\d+)/)?.[1]),
    );
    return buildSections(
      names.map((name) => {
        const xml = new DOMParser().parseFromString(
          strFromU8(files[name]!),
          "application/xml",
        );
        if (xml.querySelector("parsererror"))
          throw new Error("幻灯片内容无法解析");
        const text = Array.from(
          xml.getElementsByTagNameNS(
            "http://schemas.openxmlformats.org/drawingml/2006/main",
            "p",
          ),
        )
          .map((paragraph) =>
            Array.from(
              paragraph.getElementsByTagNameNS(
                "http://schemas.openxmlformats.org/drawingml/2006/main",
                "t",
              ),
            )
              .map((part) => part.textContent ?? "")
              .join(""),
          )
          .join("\n");
        return textSection(
          locale.startsWith("zh")
            ? `第 ${name.match(/slide(\d+)/)?.[1]} 张幻灯片`
            : `Slide ${name.match(/slide(\d+)/)?.[1]}`,
          text,
        );
      }),
    );
  }
  if (["xlsx", "xlsm", "xls", "csv", "tsv"].includes(ext)) {
    if (ext === "xlsx" || ext === "xlsm") unpack(bytes);
    const workbook = XLSX.read(data, {
      type: "array",
      cellHTML: false,
      cellFormula: false,
      bookVBA: false,
      ...(ext === "tsv" ? { FS: "\t" } : {}),
    });
    return buildSections(
      workbook.SheetNames.map((name) =>
        textSection(
          locale.startsWith("zh") ? `工作表 ${name}` : `Sheet ${name}`,
          XLSX.utils.sheet_to_csv(workbook.Sheets[name]!, { blankrows: false }),
        ),
      ),
    );
  }
  if (["html", "htm"].includes(ext)) {
    const html = new DOMParser().parseFromString(
      new TextDecoder().decode(data),
      "text/html",
    );
    html
      .querySelectorAll("script,style,noscript,template")
      .forEach((node) => node.remove());
    return buildSections([
      textSection(
        locale.startsWith("zh") ? "网页" : "Web page",
        html.body.innerText || html.body.textContent || "",
      ),
    ]);
  }
  if (
    ["txt", "md", "markdown", "rst", "yaml", "yml", "json", "jsonl"].includes(
      ext,
    )
  ) {
    const content = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if (!content.trim() || content.length > 180_000)
      throw new Error("文件为空或文字超过文档上限");
    return { content, sections: [] };
  }
  throw new Error("不支持的文件格式");
}
