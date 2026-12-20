import type { DocumentReaders } from "./document-readers";
import React, { useEffect, useState } from "react";
import {
  fetchDocument,
  parseDocument,
  type DocumentKind,
  type SpreadsheetDocument,
  type TextDocument,
} from "./load-document";
import { PdfPreview } from "./PdfPreview";
import css from "./preview.css?raw";

function SpreadsheetPreview({ document }: { document: SpreadsheetDocument }) {
  const [sheetIndex, setSheetIndex] = useState(0);
  const [page, setPage] = useState(0);
  const sheet = document.sheets[sheetIndex];
  if (!sheet) return <p>此文件没有可预览的工作表。</p>;
  const pages = Math.max(1, Math.ceil(sheet.rows.length / 100));
  return (
    <div className="document-spreadsheet">
      <div className="document-controls">
        <label>
          工作表{" "}
          <select
            value={sheetIndex}
            onChange={(event) => {
              setSheetIndex(Number(event.target.value));
              setPage(0);
            }}
          >
            {document.sheets.map((item, index) => (
              <option key={index} value={index}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <button disabled={!page} onClick={() => setPage(page - 1)}>
          上一页
        </button>
        <span>
          {page + 1} / {pages}
        </span>
        <button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
          下一页
        </button>
      </div>
      <p className="document-note">
        数据预览，不执行宏或重新计算公式。
        {sheet.truncated ? "此工作表仅显示前 10,000 行、256 列。" : ""}
        {document.sheets.length === 100 ? "最多显示前 100 张工作表。" : ""}
      </p>
      <div className="document-table-scroll">
        <table>
          <tbody>
            {sheet.rows
              .slice(page * 100, (page + 1) * 100)
              .map((row, index) => (
                <tr key={page * 100 + index}>
                  <th scope="row">{page * 100 + index + 1}</th>
                  {row.map((cell, column) => (
                    <td key={column}>{cell}</td>
                  ))}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function DocumentPreview({
  readers,
  kind,
  source,
  name,
  visible,
  dark,
}: {
  readers: DocumentReaders;
  kind: DocumentKind;
  source: string;
  name: string;
  visible: boolean;
  dark: boolean;
}) {
  const [result, setResult] = useState<TextDocument | SpreadsheetDocument>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!visible || kind === "pdf") return;
    const controller = new AbortController();
    setResult(undefined);
    setError("");
    void Promise.all([
      fetchDocument(source, controller.signal),
      kind === "document" ? readers.word() : undefined,
    ])
      .then(async ([data, word]) => {
        controller.signal.throwIfAborted();
        const parsed = await parseDocument(kind, data, name, word);
        if (!controller.signal.aborted) setResult(parsed);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(
            cause instanceof Error &&
              /40 MiB|解压内容过大|无法读取文件|未找到|已损坏/.test(
                cause.message,
              )
              ? cause.message
              : "无法预览此文档，请使用外部应用打开。",
          );
      });
    return () => {
      controller.abort();
    };
  }, [kind, source, name, visible, readers]);
  return (
    <div className={`document-preview${dark ? " document-preview-dark" : ""}`}>
      <style>{css}</style>
      {visible &&
        (kind === "pdf" ? (
          <PdfPreview source={source} readers={readers} />
        ) : error ? (
          <p role="alert">{error}</p>
        ) : !result ? (
          <p role="status">正在加载文档…</p>
        ) : result.kind === "sheets" ? (
          <SpreadsheetPreview key={source} document={result} />
        ) : (
          <>
            <p className="document-note">
              {kind === "presentation"
                ? "幻灯片文字预览，不保留原始版式、图片和动画。"
                : "文档文字预览，不保留原始版式和图片。"}
            </p>
            {result.pages.map((text, index) => (
              <section key={index} className="document-text-page">
                {kind === "presentation" && <h3>第 {index + 1} 页</h3>}
                <div>{text || "此页没有可预览的文字。"}</div>
              </section>
            ))}
          </>
        ))}
    </div>
  );
}
