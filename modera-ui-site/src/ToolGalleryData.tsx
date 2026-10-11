import type { ToolExecutionProps } from "@modera/ui";
import { FileText, Folder, Globe, ListTodo, MessageCircleQuestion, MousePointerClick, Search, SquareTerminal, Wrench } from "lucide-react";
import data from "./tool-gallery-fixtures.json";
import "./tool-gallery.css";

export type Node = { type: string; [key: string]: unknown };
export type View = { title?: string; badge?: string; children?: Node[] };
export type Fixture = { id: string; tool: string; input: unknown; output: unknown; view?: View; pendingView?: View; images?: { mimeType: string; data: string }[] };
export type Definition = { id: string; title: string; description?: string; locales?: Record<string, { title?: string; description?: string }>; presentation?: { icon?: string; kind?: ToolExecutionProps["kind"]; tone?: "slate" | "blue" | "teal" | "violet" | "amber" | "rose"; targets?: string[]; metrics?: { path: string; format: string; label: string }[] } };
export const fixtures = data.fixtures as Fixture[];
export const definitions = data.definitions as Definition[];
export const byId = new Map(definitions.map((definition) => [definition.id, definition]));
export function ToolGlyph({ name }: { name?: string }) { const icons: Record<string, typeof Wrench> = { globe: Globe, browser: Globe, search: Search, file: FileText, folder: Folder, terminal: SquareTerminal, todo: ListTodo, question: MessageCircleQuestion, cursor: MousePointerClick }; const Icon = icons[name ?? ""] ?? Wrench; return <Icon size={14} />; }
export const groupNames: Record<string, string> = { all: "全部工具", web: "网络搜索", browser: "浏览器", file: "文件读取", edit: "文件编辑", search: "项目搜索", terminal: "终端", tasks: "任务清单", question: "用户交互" };
function readPath(value: unknown, path: string): unknown { return path.split(".").reduce<unknown>((current, key) => current && typeof current === "object" ? (current as Record<string, unknown>)[key] : undefined, value); }
export function targetOf(fixture: Fixture, definition: Definition): string {
  for (const key of ["url", "path", "title"]) { const value = readPath(fixture.output, key); if (typeof value === "string" && value) return key === "url" ? value.replace(/^https?:\/\//, "") : value; }
  for (const key of definition.presentation?.targets ?? ["path", "query", "command", "url", "action"]) { const value = readPath(fixture.input, key); if (typeof value === "string" && value) return value; }
  return "";
}
export function metricOf(fixture: Fixture, definition: Definition): string {
  for (const spec of definition.presentation?.metrics ?? []) { const value = readPath(fixture.output, spec.path); const count = spec.format === "count" && Array.isArray(value) ? value.length : spec.format === "chars" && typeof value === "string" ? value.length : typeof value === "number" ? value : undefined; if (count !== undefined) return `${spec.format === "ms" ? (count / 1000).toFixed(1) : count.toLocaleString()} ${spec.format === "ms" ? "s" : spec.label}`; }
  return "";
}
