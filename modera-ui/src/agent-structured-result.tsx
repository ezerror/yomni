"use client";
import {
  FileText,
  Image as ImageIcon,
  Folder,
  Globe2,
  CheckCircle2,
  Code2,
  Search,
  Cookie,
  Circle,
  Terminal,
} from "lucide-react";
import { AgentResultLink as PreviewLink } from "./agent-result-link.js";
import { AgentDataResult } from "./agent-data-result.js";

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const fileHref = (value: unknown) => {
  const path = str(value);
  return /^(?:[A-Za-z]:[\\/]|\/)/.test(path)
    ? path
    : `./${path.replace(/^[.\\/]+/, "")}`;
};
function FileIcon({ name, directory }: { name: string; directory?: boolean }) {
  const code = /\.(tsx?|jsx?|json|html|css|ya?ml)$/.test(name);
  const image = /\.(png|jpe?g|webp|gif|bmp)$/i.test(name);
  const pdf = /\.pdf$/i.test(name);
  return directory ? (
    <Folder size={14} className="mu-result-file-folder" />
  ) : image ? (
    <ImageIcon size={14} className="mu-result-file-image" />
  ) : pdf ? (
    <FileText size={14} className="mu-result-file-pdf" />
  ) : code ? (
    <Code2 size={14} className="mu-result-file-code" />
  ) : (
    <FileText size={14} />
  );
}

type ResultProps = { value: unknown; zh?: boolean };
export function AgentFileResult({value, zh = true}: ResultProps) {
  if (record(value) && (value.type === "image" || Array.isArray(value.images)))
    return <div className="mu-result-compact-output"><div className="mu-result-output-caption"><ImageIcon size={13} /><span>{str(value.path)}</span></div>{typeof value.warning === "string" && <small>{value.warning}</small>}</div>;
  if (record(value) && Array.isArray(value.entries))
    return (
      <div className="mu-result-compact-output">
        <div className="mu-result-output-caption">
          <Folder size={13} />
          {str(value.path)}
        </div>
        <div className="mu-result-directory-list">
          {value.entries.map(
            (entry, i) =>
              record(entry) && (
                <div key={i}>
                  <FileIcon
                    name={str(entry.name)}
                    directory={entry.type === "directory"}
                  />
                  {entry.type === "directory" ? (
                    <span>{str(entry.name)}</span>
                  ) : (
                    <PreviewLink
                      href={fileHref(
                        `${str(value.path).replace(/[\\/]$/, "")}/${str(entry.name)}`,
                      )}
                    >
                      {str(entry.name)}
                    </PreviewLink>
                  )}
                  {entry.type === "symlink" && <small>link</small>}
                </div>
              ),
          )}
        </div>
        {value.hasMore === true && (
          <p className="mu-result-output-caption">
            {zh ? "还有更多目录项" : "More entries available"}
          </p>
        )}
      </div>
    );
  if (record(value) && typeof value.content === "string")
    return (
      <div className="mu-result-compact-output">
        <div className="mu-result-output-caption">
          <FileText size={13} />
          <PreviewLink href={fileHref(value.path)}>
            {str(value.path)}
          </PreviewLink>
          <small>
            {str(value.encoding)} · {str(value.totalLines ?? "")}{" "}
            {zh ? "行" : "lines"}
          </small>
        </div>
        <pre className="mu-result-source-content">{value.content}</pre>
        {value.hasMore === true && (
          <small>{zh ? "内容未全部读取" : "Partial content"}</small>
        )}
      </div>
    );
  return <AgentDataResult value={value} zh={zh} />;
}
export function AgentSearchResult({value, zh = true}: ResultProps) {
  if (record(value)) {
    if (Array.isArray(value.files))
      return (
        <div className="mu-result-compact-output">
          <div className="mu-result-directory-list">
            {value.files.map((path, i) => (
              <div key={i}>
                <FileIcon name={str(path)} />
                <PreviewLink href={fileHref(path)}>{str(path)}</PreviewLink>
              </div>
            ))}
          </div>
          {!value.files.length && (
            <p>{zh ? "没有匹配的文件" : "No matching files"}</p>
          )}
        </div>
      );
    if (Array.isArray(value.matches))
      return (
        <div className="mu-result-compact-output mu-result-search-matches">
          {value.matches.map(
            (match, i) =>
              record(match) && (
                <div key={i}>
                  <span className="mu-result-match-location">
                    <Search size={12} />
                    <PreviewLink href={fileHref(match.path)}>
                      {str(match.path)}
                    </PreviewLink>
                    <b>:{str(match.line)}</b>
                  </span>
                  <code>{str(match.text)}</code>
                </div>
              ),
          )}
          {!value.matches.length && <p>{zh ? "没有匹配内容" : "No matches"}</p>}
        </div>
      );
  }
  return <AgentDataResult value={value} zh={zh} />;
}
export function AgentBrowserResult({value, zh = true}: ResultProps) {
  if (
    Array.isArray(value) &&
    value.every((v) => record(v) && "instanceId" in v)
  )
    return (
      <div className="mu-result-browser-tab-results">
        {value.map(
          (tab, i) =>
            record(tab) && (
              <div key={i} className={tab.active ? "mu-result-active" : ""}>
                <Globe2 size={14} />
                <div>
                  <strong>{str(tab.title) || str(tab.url)}</strong>
                  <PreviewLink href={str(tab.url)}>{str(tab.url)}</PreviewLink>
                </div>
                {tab.active === true && (
                  <small className="mu-result-active-label">
                    {zh ? "当前" : "Active"}
                  </small>
                )}
                <code>{str(tab.instanceId)}</code>
              </div>
            ),
        )}
        {!value.length && <p>{zh ? "没有打开的标签" : "No open tabs"}</p>}
      </div>
    );
  if (Array.isArray(value))
    return (
      <div className="mu-result-browser-console">
        {value.map(
          (entry, i) =>
            record(entry) && (
              <div key={i}>
                <Terminal size={12} />
                <small>{str(entry.level)}</small>
                <code>{str(entry.message)}</code>
              </div>
            ),
        )}
      </div>
    );
  if (!record(value)) return undefined;
  if (Array.isArray(value.cookies))
    return (
      <div className="mu-result-compact-output">
        <div className="mu-result-output-caption">
          <Cookie size={14} />
          {value.cookies.length} Cookie
          {value.masked === true && (
            <small>{zh ? "值已隐藏" : "Values masked"}</small>
          )}
        </div>
        <div className="mu-result-result-table-scroll">
          <table className="mu-result-result-table">
            <thead>
              <tr>
                {[
                  zh ? "名称" : "Name",
                  zh ? "域名" : "Domain",
                  zh ? "值" : "Value",
                  "Secure",
                  "HttpOnly",
                ].map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {value.cookies.map(
                (c, i) =>
                  record(c) && (
                    <tr key={i}>
                      <td>{str(c.name)}</td>
                      <td>{str(c.domain)}</td>
                      <td>
                        <code>{str(c.value)}</code>
                      </td>
                      <td>{c.secure ? "✓" : "—"}</td>
                      <td>{c.httpOnly ? "✓" : "—"}</td>
                    </tr>
                  ),
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  if (Array.isArray(value.nodes) || Array.isArray(value.elements)) {
    const nodes = (value.nodes ?? value.elements) as unknown[];
    return (
      <div className="mu-result-compact-output">
        <div className="mu-result-output-caption">
          <Code2 size={14} />
          {nodes.length} {zh ? "个页面元素" : "page elements"}
        </div>
        <div className="mu-result-element-results">
          {nodes.map(
            (node, i) =>
              record(node) && (
                <div key={i}>
                  <code>{str(node.ref ?? node.backendDOMNodeId ?? i)}</code>
                  <small>{str(node.role)}</small>
                  <span>{str(node.name ?? node.text)}</span>
                </div>
              ),
          )}
        </div>
        {typeof value.text === "string" && (
          <pre className="mu-result-source-content">{value.text}</pre>
        )}
      </div>
    );
  }
  const actions: Record<string, string> = {
    clicked: zh ? "已点击目标元素" : "Element clicked",
    hovered: zh ? "已移动到目标" : "Target hovered",
    matched: zh ? "等待条件已满足" : "Condition matched",
    waited: zh ? "等待结束" : "Wait finished",
    typed: zh ? "已输入字符" : "Characters typed",
    uploaded: zh ? "已上传文件" : "Files uploaded",
    pressed: zh ? "已发送按键" : "Key pressed",
    closed: zh ? "已关闭标签" : "Tab closed",
    deleted: zh ? "已删除 Cookie" : "Cookies removed",
    values: zh ? "已选择选项" : "Options selected",
  };
  const key = Object.keys(actions).find((k) => k in value);
  const actionResult = key ? (
      <div className="mu-result-browser-action-result">
        <CheckCircle2 size={16} />
        <span>{actions[key]}</span>
        {typeof value[key] !== "boolean" && (
          <code>
            {Array.isArray(value[key])
              ? value[key].join(", ")
              : str(value[key])}
          </code>
        )}
      </div>
    ) : null;
  if (typeof value.url === "string")
    return (
      <div className="mu-result-compact-output">
        {actionResult}
        <div className="mu-result-browser-page-result">
          <Globe2 size={19} />
          <div>
            <strong>{str(value.title) || value.url}</strong>
            <PreviewLink href={value.url}>{value.url}</PreviewLink>
          </div>
          <code>{str(value.instanceId)}</code>
        </div>
        {typeof value.text === "string" && (
          <pre className="mu-result-source-content">{value.text}</pre>
        )}
      </div>
    );
  if (actionResult) return actionResult;
  return <AgentDataResult value={value} zh={zh} />;
}
