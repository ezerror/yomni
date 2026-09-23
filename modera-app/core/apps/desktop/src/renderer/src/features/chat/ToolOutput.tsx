import { StructuredOutput } from "./StructuredOutput";
import "./structured-output.css";
import { useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  FileText,
  Folder,
  ArrowUpRight,
  Circle,
  CircleDot,
} from "lucide-react";
import type { ToolPresentation } from "@modera/contracts";
import { PreviewLink } from "../panels/PreviewLink";
const labels: Record<string, string> = {
  url: "页面地址",
  title: "标题",
  path: "路径",
  text: "文本",
  content: "内容",
  type: "类型",
  name: "名称",
  line: "行",
  column: "列",
  entries: "目录内容",
  matches: "匹配结果",
  files: "文件",
  stdout: "标准输出",
  stderr: "错误输出",
  exitCode: "退出码",
  durationMs: "耗时（毫秒）",
  status: "状态",
  active: "当前标签",
  loading: "加载中",
  instanceId: "标签标识",
  nodes: "无障碍节点",
  role: "角色",
  ref: "元素引用",
  cookies: "Cookie",
  domain: "域名",
  value: "值",
  masked: "已隐藏值",
  secure: "安全连接",
  httpOnly: "HttpOnly",
  total: "总计",
  typed: "输入字符",
  clicked: "点击完成",
  hovered: "悬停完成",
  waited: "等待完成",
  matched: "条件已满足",
  pressed: "按键",
  uploaded: "上传文件数",
  values: "选项",
  closed: "已关闭",
  deleted: "已删除",
  hasMore: "还有更多",
  truncated: "已截断",
  nextOffset: "下一页位置",
  nextLine: "下一行",
  nextCursor: "下一页游标",
  selected: "选择",
  question: "问题",
  answer: "回答",
  summary: "概览",
  encoding: "编码",
  startLine: "起始行",
  endLine: "结束行",
  totalLines: "总行数",
  size: "大小",
  bytes: "字节",
  readyState: "页面状态",
  snippet: "摘要",
  source: "来源",
  changes: "变更",
  applied: "已应用",
  replacements: "修改数量",
};
function fieldName(key: string, zh: boolean) {
  return zh ? (labels[key] ?? key) : key.replace(/([A-Z])/g, " $1");
}
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function ToolOutput({
  value,
  kind,
  zh,
}: {
  value: unknown;
  kind?: ToolPresentation["kind"] | undefined;
  zh: boolean;
}) {
  const structured = StructuredOutput({ value, kind, zh });
  if (structured !== undefined) return <>{structured}</>;
  if (record(value) && kind === "web" && Array.isArray(value.results))
    return (
      <div className="tool-source-list">
        {value.results.map(
          (item, i) =>
            record(item) && (
              <article key={i}>
                <span className="tool-source-index">{i + 1}</span>
                <div>
                  <PreviewLink href={String(item.url ?? "")}>
                    {String(item.title ?? item.url)}
                    <ArrowUpRight size={12} />
                  </PreviewLink>
                  <small>{String(item.source ?? "")}</small>
                  <p>{String(item.snippet ?? "")}</p>
                </div>
              </article>
            ),
        )}
      </div>
    );
  if (record(value) && kind === "tasks" && Array.isArray(value.todos))
    return (
      <div className="tool-task-list">
        {value.todos.map(
          (item, i) =>
            record(item) && (
              <div
                key={i}
                className={item.status === "completed" ? "complete" : ""}
              >
                {item.status === "completed" ? (
                  <CheckCircle2 size={16} />
                ) : ["in_progress", "inProgress"].includes(
                    String(item.status),
                  ) ? (
                  <CircleDot size={16} />
                ) : (
                  <Circle size={16} />
                )}
                <span>{String(item.content ?? "")}</span>
                <small>{String(item.status ?? "")}</small>
              </div>
            ),
        )}
      </div>
    );
  if (record(value) && kind === "terminal")
    return (
      <div className="tool-terminal-output">
        {typeof value.command === "string" && (
          <div className="tool-terminal-prompt">$ {value.command}</div>
        )}
        {typeof value.stdout === "string" && (
          <pre>{value.stdout || (zh ? "无标准输出" : "No output")}</pre>
        )}
        {typeof value.stderr === "string" && value.stderr && (
          <pre className="tool-stderr">{value.stderr}</pre>
        )}
        <Data
          value={Object.fromEntries(
            Object.entries(value).filter(
              ([k]) => !["stdout", "stderr", "command"].includes(k),
            ),
          )}
          zh={zh}
        />
      </div>
    );
  return <Data value={value} zh={zh} />;
}
function Data({
  value,
  zh,
  depth = 0,
}: {
  value: unknown;
  zh: boolean;
  depth?: number;
}) {
  const [more, setMore] = useState(false);
  if (value === null || value === undefined)
    return <span className="tool-empty">{zh ? "无内容" : "No content"}</span>;
  if (typeof value === "boolean")
    return (
      <span className={`tool-value-bool ${value ? "yes" : "no"}`}>
        {value ? <CheckCircle2 size={13} /> : <Circle size={13} />}{" "}
        {value ? (zh ? "是" : "Yes") : zh ? "否" : "No"}
      </span>
    );
  if (typeof value === "number")
    return <span className="tool-value-number">{value.toLocaleString()}</span>;
  if (typeof value === "string") {
    if (/^https?:\/\//.test(value) && !/\s/.test(value))
      return <PreviewLink href={value}>{value}</PreviewLink>;
    return value.includes("\n") || value.length > 160 ? (
      <pre className="tool-text-block">
        {value.slice(0, more ? 24000 : 2500)}
        {value.length > 2500 && !more && (
          <button onClick={() => setMore(true)}>
            {zh ? "展开内容" : "Show more"}
          </button>
        )}
      </pre>
    ) : (
      <span>{value || "—"}</span>
    );
  }
  if (depth > 4)
    return (
      <span className="tool-empty">
        {zh ? "嵌套数据请查看原始结果" : "See raw output for nested data"}
      </span>
    );
  if (Array.isArray(value)) {
    if (!value.length)
      return <div className="tool-empty">{zh ? "没有匹配项" : "No items"}</div>;
    const rows = value.slice(0, more ? 100 : 8);
    return (
      <div className="tool-data-list">
        {rows.map((item, i) => (
          <div className="tool-data-row" key={i}>
            <span className="tool-row-icon">
              {record(item) && item.type === "directory" ? (
                <Folder size={14} />
              ) : (
                <FileText size={14} />
              )}
            </span>
            <div>
              <Data value={item} zh={zh} depth={depth + 1} />
            </div>
          </div>
        ))}
        {value.length > rows.length &&
          (!more ? (
            <button className="tool-more" onClick={() => setMore(true)}>
              <ChevronDown size={13} />
              {zh
                ? `显示更多 · 共 ${value.length} 项`
                : `Show more · ${value.length} items`}
            </button>
          ) : (
            <span className="tool-empty">
              {zh
                ? "其余项目请查看调用详情"
                : "See call details for remaining items"}
            </span>
          ))}
      </div>
    );
  }
  if (record(value)) {
    const fields = Object.entries(value).filter(
      ([key, v]) =>
        v !== undefined && !["contentTrust", "version", "images"].includes(key),
    );
    if (!fields.length)
      return (
        <div className="tool-empty">
          <CheckCircle2 size={16} /> {zh ? "操作已完成" : "Operation completed"}
        </div>
      );
    return (
      <dl className="tool-data-fields">
        {fields.slice(0, 35).map(([key, v]) => (
          <div
            key={key}
            className={
              typeof v === "object" ||
              (typeof v === "string" && (v.length > 160 || v.includes("\n")))
                ? "wide"
                : ""
            }
          >
            <dt>{fieldName(key, zh)}</dt>
            <dd>
              <Data value={v} zh={zh} depth={depth + 1} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return <span>{String(value)}</span>;
}
