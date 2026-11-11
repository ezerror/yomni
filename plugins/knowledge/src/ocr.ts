import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
// Use the same local ONNX OCR family as Octop. Text PDFs retain their own text;
// only pages without text are rendered and sent to the local OCR engine.
const worker = String.raw`
import json, pathlib, sys
import pymupdf
from rapidocr import RapidOCR
path, name = sys.argv[1:3]
engine = None
def recognize(data):
    global engine
    if engine is None:
        engine = RapidOCR()
    result = engine(data)
    return '\n'.join(str(x).strip() for x in (result.txts or ()) if str(x).strip())
parts = []
if name.lower().endswith('.pdf'):
    with pymupdf.open(path, filetype='pdf') as doc:
        if len(doc) > 2000:
            raise ValueError('too many pages')
        for i, page in enumerate(doc):
            text = page.get_text('text').strip()
            if not text:
                scale = min(2, 3000 / max(page.rect.width, page.rect.height, 1))
                text = recognize(page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False).tobytes('png'))
            if text.strip():
                parts.append({'label': f'第 {i + 1} 页', 'text': text.strip()})
else:
    text = recognize(pathlib.Path(path).read_bytes())
    if text.strip():
        parts.append({'label': '图片', 'text': text.strip()})
print('YOMNI_OCR_RESULT:' + json.dumps(parts, ensure_ascii=False))
`;

export async function localOcr(path: string, filename: string, signal?: AbortSignal) {
  const options = { windowsHide: true, timeout: 900_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" }, ...(signal ? { signal } : {}) };
  const { stdout } = await run("uv", ["run", "--no-project", "--python", "3.12", "--with", "rapidocr==3.10.0", "--with", "onnxruntime==1.31.1", "--with", "pymupdf==2.0", "python", "-c", worker, path, filename], options);
  const line = stdout.split(/\r?\n/u).reverse().find((item) => item.startsWith("YOMNI_OCR_RESULT:"));
  if (!line) throw new Error("OCR 返回结果无效");
  const sections: unknown = JSON.parse(line.slice("YOMNI_OCR_RESULT:".length));
  if (!Array.isArray(sections) || !sections.length || sections.length > 2000) throw new Error("文件没有可识别的文字");
  let content = "", lineNumber = 1;
  const positions: { label: string; line: number }[] = [];
  for (const section of sections) {
    if (!section || typeof section.label !== "string" || typeof section.text !== "string" || !section.text.trim()) throw new Error("OCR 返回结果无效");
    const text = `## ${section.label}\n\n${section.text.trim()}\n\n`;
    positions.push({ label: section.label, line: lineNumber });
    content += text;
    lineNumber += (text.match(/\n/g) ?? []).length;
    if (content.length > 180_000) throw new Error("提取文字超过文档上限，请拆分文件后导入");
  }
  return { content, sections: positions };
}
