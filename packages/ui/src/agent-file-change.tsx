"use client";
import { useState } from "react";
import { AgentDiffResult } from "./agent-tool-results.js";
import { PierreFileIcon as FileTypeIcon } from "./pierre-file-icon.js";
export interface AgentFileChangeData {
  path?: string;
  before?: string;
  after?: string;
  patch?: string;
  movePath?: string;
  startLine?: number;
  reviewIsExcerpt?: boolean;
  bytes?: number;
  status?: string;
  files?: AgentFileChangeData[];
  approval?: boolean;
}
export function AgentFileChange({
  value,
  locale = "zh",
  paginate = false,
  reveal,
}: {
  value: AgentFileChangeData;
  locale?: "zh" | "en";
  paginate?: boolean;
  reveal?: { fileIndex?: number; diffPage?: number } | undefined;
}) {
  const t = (zh: string, en: string) => (locale === "zh" ? zh : en);
  const [active, setActive] = useState<number | null>(0);
  const applied = value.status === "applied";
  const hasReview = (value.files ?? [value]).some(
    (file) => typeof file.before === "string" && typeof file.after === "string",
  );
  return (
    <section className="yomni-agent-tool-view yomni-filesystem-changes">
      {!value.approval &&
        !applied &&
        value.status !== "running" &&
        value.status !== "interrupted" &&
        value.status !== "declined" &&
        hasReview && (
          <small>
            {t(
              "仅预览，尚未修改文件。请检查差异，应用仍需宿主审批。",
              "Preview only; no files changed. Applying requires host approval.",
            )}
          </small>
        )}
      {(value.files ?? [value]).map((file, index) => (
        <section
          className="yomni-agent-tool-view"
          key={`${file.path}:${index}`}
          data-file-change-index={index}
        >
          {file.path &&
            (!value.approval ||
              !(
                file.patch ||
                (file.before !== undefined && file.after !== undefined)
              )) && (
              <div
                className="yomni-filesystem-change-path"
                data-applied={applied}
              >
                <FileTypeIcon path={file.path} />{" "}
                <span>
                  {file.path}
                  {file.movePath ? ` → ${file.movePath}` : ""}
                </span>
              </div>
            )}
          {(file.patch ||
            (typeof file.before === "string" &&
              typeof file.after === "string")) && (
            <AgentDiffResult
              {...(value.approval && file.path
                ? {
                    review: {
                      open: active === index,
                      toggle: () => setActive(active === index ? null : index),
                      label: (
                        <>
                          <FileTypeIcon path={file.path} />
                          <span>
                            {file.path}
                            {file.movePath ? " → " + file.movePath : ""}
                          </span>
                        </>
                      ),
                    },
                  }
                : {})}
              before={file.before}
              after={file.after}
              patch={file.patch}
              truncated={!!file.reviewIsExcerpt}
              startLine={file.startLine}
              paginate={paginate}
              reveal={reveal?.fileIndex === index ? reveal : undefined}
            />
          )}
          {(!value.approval || !file.path || active === index) &&
            file.reviewIsExcerpt && (
              <small>
                {t(
                  "差异仅展示节选，请查看完整文件。",
                  "Diff is an excerpt; inspect the full file.",
                )}
              </small>
            )}
          {applied && file.bytes !== undefined && (
            <small>{file.bytes} bytes</small>
          )}
        </section>
      ))}
    </section>
  );
}
