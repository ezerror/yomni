"use client";
import { parseSkillResult } from "./skill-result.js";
import { Blocks, BookOpen } from "./icons.js";
import { AgentResultLink } from "./agent-result-link.js";

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === "string" ? value : "";

/** Compact metadata first, full source and instructions available on demand. */
export function AgentExtensionResult({ name, value, zh }: { name: string; value: unknown; zh: boolean }) {
  const data = name === "skill_execute" ? parseSkillResult(value) ?? record(value) : record(value);
  const label = (cn: string, en: string) => zh ? cn : en;
  const item = (raw: unknown, index: number) => {
    const entry = record(raw), metadata = Object.keys(record(entry.manifest)).length ? record(entry.manifest) : entry;
    const title = text(metadata.name) || text(metadata.title) || text(entry.skillId) || text(metadata.id);
    const path = text(entry.rootPath) || text(metadata.rootPath) || text(entry.url);
    const state = text(entry.state || entry.status);
    const receipt = state && state !== "active" ? ({ error: label("异常", "Error"), disabled: label("已停用", "Disabled"), inactive: label("未激活", "Inactive") } as Record<string, string>)[state] ?? state : typeof entry.enabled === "boolean" ? entry.enabled ? label("已启用", "Enabled") : label("已停用", "Disabled") : "";
    return <details className="yomni-extension-item" key={index}>
      <summary><Blocks size={14} /><strong>{title || label("扩展", "Extension")}</strong>{receipt && <small>{receipt}</small>}</summary>
      {text(metadata.description) && <p>{text(metadata.description)}</p>}
      <dl>{text(metadata.id || entry.skillId) && <><dt>ID</dt><dd>{text(metadata.id || entry.skillId)}</dd></>}{path && <><dt>{label("来源", "Source")}</dt><dd>{/^https?:/.test(path) ? <AgentResultLink href={path}>{path}</AgentResultLink> : path}</dd></>}</dl>
    </details>;
  };
  const groups = ["skills", "mcp", "plans"].filter(key => Array.isArray(data[key]));
  const content = text(data.instructions) || text(data.content);
  return <section className="yomni-extension-result">
    {groups.map(key => <section key={key}><div className="yomni-extension-label">{key === "skills" ? label("技能", "Skills") : key === "plans" ? label("安装计划", "Installation plans") : "MCP"} · {(data[key] as unknown[]).length}</div>{(data[key] as unknown[]).map(item)}{!(data[key] as unknown[]).length && <p className="yomni-extension-label">{label("暂无项目", "No items")}</p>}</section>)}
    {!content && !groups.length && Boolean(data.skillId || data.manifest || data.name || data.server) && item(data.server ?? data, 0)}
    {content && text(data.rootPath) && <div className="yomni-extension-label" title={text(data.rootPath)}>{text(data.rootPath)}</div>}
    {Array.isArray(data.allowedTools) && data.allowedTools.length > 0 && <div className="yomni-extension-label">{label("允许工具", "Allowed tools")}: {data.allowedTools.join(", ")}</div>}
    {text(data.status) && <div className="yomni-extension-label">{({ installed: label("已安装", "Installed"), already_installed: label("已安装", "Already installed") } as Record<string, string>)[text(data.status)] ?? text(data.status)}</div>}
    {content && <details className="yomni-extension-content" open><summary><BookOpen size={14} />{name === "skill_resource_read" ? label("资源内容", "Resource content") : label("技能指令", "Skill instructions")}</summary><pre>{content}</pre>{text(data.path) && <small>{text(data.path)}</small>}{typeof data.nextOffset === "number" && <small>{label("后续偏移", "Next offset")}: {data.nextOffset}</small>}</details>}
    {Array.isArray(data.candidates) && data.candidates.map((url, index) => typeof url === "string" ? <AgentResultLink key={index} href={url}>{url}</AgentResultLink> : null)}
    {text(data.message) && <p>{text(data.message)}</p>}
    {Array.isArray(record(data.resources).entries) && <details><summary>{label("资源目录", "Resources")}</summary><pre>{(record(data.resources).entries as unknown[]).map(entry => text(record(entry).path) + (record(entry).kind === "directory" ? "/" : "")).join("\n")}</pre>{record(data.resources).truncated === true && <small>{label("目录已截断", "Directory truncated")}</small>}</details>}
    {text(data.error) && <p role="alert">{text(data.error)}</p>}
    {text(data.resourceTree) && <details><summary>{label("资源目录", "Resources")}</summary><pre>{text(data.resourceTree)}</pre></details>}
    {!(name === "skill_execute" && content) && <details><summary>{label("完整返回数据", "Full result data")}</summary><pre>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</pre></details>}
  </section>;
}
