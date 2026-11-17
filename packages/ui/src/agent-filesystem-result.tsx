"use client";
import { PierreFileIcon as FileTypeIcon } from "./files.js";
import { AgentResultLink } from "./agent-result-link.js";
import { AgentDataResult } from "./agent-data-result.js";

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (value == null ? "" : String(value));
const href = (path: string) =>
  /^(?:[A-Za-z]:[\\/]|\/)/.test(path)
    ? path
    : `./${path.replace(/^[.\\/]+/, "")}`;

/** File contents have their own reading layout; technical fields remain in call details. */
export function AgentFilesystemResult({
  value,
  zh = true,
}: {
  value: unknown;
  zh?: boolean;
}) {
  if (!record(value)) return <AgentDataResult value={value} zh={zh} />;
  const path = text(value.path);
  const caption = path && (
    <div className="yomni-filesystem-path">
      <AgentResultLink href={href(path)}>{path}</AgentResultLink>
    </div>
  );
  const notice = value.hasMore === true && (
    <small className="yomni-filesystem-notice">
      {zh
        ? "仅展示本次读取的内容，还有更多结果"
        : "This page is partial; more results are available"}
    </small>
  );
  if (Array.isArray(value.entries))
    return (
      <section className="yomni-filesystem-result yomni-result-compact-output">
        {caption}
        <div className="yomni-result-directory-list">
          {value.entries.map((entry, index) => {
            const item = record(entry)
              ? entry
              : {
                  name: text(entry).replace(/\/$/, ""),
                  type: text(entry).endsWith("/") ? "directory" : "file",
                };
            const name = text(item.name);
            const directory = item.type === "directory";
            return (
              <div key={index}>
                <FileTypeIcon
                  path={name}
                  kind={directory ? "directory" : "file"}
                />
                {directory ? (
                  <span>{name}</span>
                ) : (
                  <AgentResultLink
                    href={href(`${path.replace(/[\\/]$/, "")}/${name}`)}
                  >
                    {name}
                  </AgentResultLink>
                )}
                {item.type === "symlink" && (
                  <small>{zh ? "链接" : "link"}</small>
                )}
              </div>
            );
          })}
        </div>
        {!value.entries.length && (
          <small className="yomni-filesystem-notice">
            {zh ? "目录为空" : "Empty directory"}
          </small>
        )}
        {notice}
      </section>
    );
  if (value.type === "image") {
    const width = value.originalWidth ?? value.width;
    const height = value.originalHeight ?? value.height;
    return (
      <section className="yomni-filesystem-result yomni-filesystem-image-meta">
        {caption}
        <small className="yomni-filesystem-notice">
          {path.split(".").at(-1)?.toUpperCase()}
          {typeof width === "number" &&
            typeof height === "number" &&
            ` · ${width} × ${height}`}
        </small>
        {typeof value.warning === "string" && (
          <small className="yomni-filesystem-notice">{text(value.warning)}</small>
        )}
      </section>
    );
  }
  if (typeof value.content === "string") {
    const lines = value.content === "" ? [] : value.content.split(/\r?\n/);
    const first = lines[0]?.match(/^\s*(\d+): ?/);
    const start = first
      ? Number(first[1])
      : typeof value.startLine === "number"
        ? value.startLine
        : 1;
    // Only strip prefixes when every line is sequential; byte pages stay unnumbered.
    const numbered =
      !!first &&
      lines.every(
        (line, index) =>
          Number(line.match(/^\s*(\d+): ?/)?.[1]) === start + index,
      );
    const showNumbers = numbered || typeof value.startLine === "number";
    return (
      <section className="yomni-filesystem-result yomni-result-compact-output">
        {caption}
        <div className="yomni-filesystem-notice">
          {typeof value.encoding === "string" && (
            <span>{text(value.encoding).toUpperCase()}</span>
          )}
          {showNumbers && lines.length > 0 && (
            <span>
              {zh ? "行" : "Lines"} {start}–{start + lines.length - 1}
              {typeof value.totalLines === "number" && ` / ${value.totalLines}`}
            </span>
          )}
        </div>
        {lines.length ? (
          <pre className="yomni-filesystem-source yomni-result-source-content">
            {lines.map((line, index) => (
              <span className="yomni-filesystem-source-line" key={index}>
                {showNumbers && (
                  <span
                    className="yomni-filesystem-line-number"
                    aria-hidden="true"
                  >
                    {start + index}
                  </span>
                )}
                <code>
                  {numbered ? line.replace(/^\s*\d+: ?/, "") : line}
                  {index < lines.length - 1 ? "\n" : ""}
                </code>
              </span>
            ))}
          </pre>
        ) : (
          <small className="yomni-filesystem-notice">
            {zh ? "文件内容为空" : "Empty file"}
          </small>
        )}
        {notice}
      </section>
    );
  }
  return <AgentDataResult value={value} zh={zh} />;
}
