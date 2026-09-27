"use client";
import { AgentDiffResult } from "./agent-tool-results.js";
export interface AgentFileChangeData { path?: string; before?: string; after?: string; startLine?: number; reviewIsExcerpt?: boolean; bytes?: number; status?: string; files?: AgentFileChangeData[]; approval?: boolean; }
export function AgentFileChange({ value, locale = "zh" }: { value: AgentFileChangeData; locale?: "zh" | "en" }) {
  const t = (zh: string, en: string) => locale === "zh" ? zh : en;
  const applied = value.status === "applied";
  return <section className="mu-agent-tool-view">
    {!applied && <small>{t("仅预览，尚未修改文件。请检查差异，应用仍需宿主审批。", "Preview only; no files changed. Applying requires host approval.")}</small>}
    {(value.files ?? [value]).map((file, index) => <section className="mu-agent-tool-view" key={`${file.path}:${index}`}>
      {file.path && <strong>{file.path}</strong>}
      {typeof file.before === "string" && typeof file.after === "string" && <AgentDiffResult before={file.before} after={file.after} startLine={file.startLine} />}
      {file.reviewIsExcerpt && <small>{t("差异仅展示节选，请查看完整文件。", "Diff is an excerpt; inspect the full file.")}</small>}
      {applied && file.bytes !== undefined && <small>{file.bytes} bytes</small>}
    </section>)}
  </section>;
}
