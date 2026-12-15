import { terminalToolTarget } from "../../../plugins/terminal/ui/tool-target";
import type { ToolExecutionProps } from "@yomni/ui";
import { FileText, Folder, Globe, ListTodo, MessageCircleQuestion, MousePointerClick, Search, SquareTerminal, Wrench } from "@yomni/ui/icons";
import data from "./tool-gallery-fixtures.json";
import "./tool-gallery.css";

export type Node = { type: string; [key: string]: unknown };
export type View = { title?: string; badge?: string; children?: Node[] };
export type Fixture = { id: string; tool: string; input: unknown; output: unknown; view?: View; pendingView?: View; images?: { mimeType: string; data: string }[] };
export type Definition = { id: string; title: string; description?: string; locales?: Record<string, { title?: string; description?: string }>; presentation?: { icon?: string; kind?: ToolExecutionProps["kind"]; tone?: "slate" | "blue" | "teal" | "violet" | "amber" | "rose"; targets?: string[]; metrics?: { path: string; format: string; label: string }[] } };
export const fixtures = [...data.fixtures, {
  id: "skill_execute", tool: "skill_execute", input: { skill: "helloagents/analyze" },
  output: '<command-message>The "Analyze" skill is loading</command-message>\n\nRead the requested project files, identify the relevant changes, and verify the result.\n\n<tool-restrictions>\nUse only the following tools within host permissions:\n- filesystem_read\n</tool-restrictions>\n\n<skill-info>\nSkill ID: helloagents/analyze\nSkill Name: Analyze\nAbsolute Path: D:\\project\\.agents\\skills\\helloagents\\analyze\n\nDirectory Structure:\nreferences/\n  checklist.md\nSKILL.md\n\nUse skill_resource_read with the Skill ID above and a relative resource path when needed.\n</skill-info>',
}] as Fixture[];
export const definitions = [...data.definitions, {
  id: "skill_execute", title: "Execute skill", locales: { "zh-CN": { title: "执行技能" } },
  description: "Expand the selected skill instructions in the current conversation.",
  presentation: { kind: "other", tone: "slate", targets: ["skill"] },
}] as Definition[];
export const byId = new Map(definitions.map((definition) => [definition.id, definition]));
export function ToolGlyph({ name }: { name?: string }) { const icons: Record<string, typeof Wrench> = { globe: Globe, browser: Globe, search: Search, file: FileText, folder: Folder, terminal: SquareTerminal, todo: ListTodo, question: MessageCircleQuestion, cursor: MousePointerClick }; const Icon = icons[name ?? ""] ?? Wrench; return <Icon size={14} />; }
export const groupNames: Record<string, string> = { all: "全部工具", web: "网络搜索", browser: "浏览器", file: "文件读取", edit: "文件编辑", search: "项目搜索", terminal: "终端", tasks: "任务清单", question: "用户交互", other: "技能与扩展" };
function readPath(value: unknown, path: string): unknown { return path.split(".").reduce<unknown>((current, key) => current && typeof current === "object" ? (current as Record<string, unknown>)[key] : undefined, value); }
export function targetOf(fixture: Fixture, definition: Definition): string {
  if (fixture.tool.startsWith("terminal_")) return terminalToolTarget(fixture.tool, fixture.input, fixture.output, "zh");
  for (const key of ["url", "path", "title"]) { const value = readPath(fixture.output, key); if (typeof value === "string" && value) return key === "url" ? value.replace(/^https?:\/\//, "") : value; }
  for (const key of definition.presentation?.targets ?? ["path", "query", "command", "url", "action"]) { const value = readPath(fixture.input, key); if (typeof value === "string" && value) return value; }
  return "";
}
export function metricOf(fixture: Fixture, definition: Definition): string {
  for (const spec of definition.presentation?.metrics ?? []) { const value = readPath(fixture.output, spec.path); const count = spec.format === "count" && Array.isArray(value) ? value.length : spec.format === "chars" && typeof value === "string" ? value.length : typeof value === "number" ? value : undefined; if (count !== undefined) return `${spec.format === "ms" ? (count / 1000).toFixed(1) : count.toLocaleString()} ${spec.format === "ms" ? "s" : spec.label}`; }
  return "";
}
