import React, { useMemo } from "react";
import { MarkdownView } from "@anypal/ui/markdown";

export const hasRichPreview = (path: string) =>
  /\.(md|markdown|mdown|mkd|mdx|html?|ipynb)$/i.test(path);

export function HtmlPreview({ content }: { content: string }) {
  const source = useMemo(
    () =>
      `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"></head><body>${content}</body></html>`,
    [content],
  );
  return (
    <iframe
      title="HTML 预览"
      className="file-html-preview"
      sandbox=""
      srcDoc={source}
    />
  );
}

type Cell = {
  cell_type?: string;
  source?: string | string[];
  outputs?: {
    text?: string | string[];
    data?: Record<string, string | string[]>;
  }[];
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) =>
  typeof value === "string"
    ? value
    : Array.isArray(value)
      ? value.filter((item) => typeof item === "string").join("")
      : "";
export function NotebookPreview({ content }: { content: string }) {
  const notebook = useMemo(() => {
    try {
      const data: unknown = JSON.parse(content);
      if (
        !isRecord(data) ||
        !Array.isArray(data.cells) ||
        !data.cells.every(isRecord)
      )
        return undefined;
      return data.cells.map((cell): Cell => ({
        ...cell,
        outputs: Array.isArray(cell.outputs)
          ? cell.outputs.filter(isRecord)
          : [],
      }));
    } catch {
      return undefined;
    }
  }, [content]);
  if (!notebook)
    return <p role="alert">无法解析 Notebook，请切换到编辑查看 JSON。</p>;
  return (
    <article className="markdown file-notebook">
      <p>
        Notebook 静态预览，不执行代码。
        {notebook.length > 500 ? "仅显示前 500 个单元格。" : ""}
      </p>
      {notebook.slice(0, 500).map((cell, index) => (
        <section key={index}>
          {cell.cell_type === "markdown" ? (
            <MarkdownView>{text(cell.source)}</MarkdownView>
          ) : (
            <pre>
              <code>{text(cell.source)}</code>
            </pre>
          )}
          {cell.outputs?.slice(0, 30).map((output, item) => (
            <div key={item}>
              {(output.text || output.data?.["text/plain"]) && (
                <pre>{text(output.text ?? output.data?.["text/plain"])}</pre>
              )}
              {(["image/png", "image/jpeg"] as const).map((mime) => {
                const data = text(output.data?.[mime]);
                return data && /^[A-Za-z0-9+/=\s]+$/.test(data) ? (
                  <img
                    key={mime}
                    alt="单元格输出"
                    src={`data:${mime};base64,${data.replace(/\s/g, "")}`}
                  />
                ) : null;
              })}
            </div>
          ))}
        </section>
      ))}
    </article>
  );
}
