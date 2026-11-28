import { useState } from "react";
import { Button, CommandMenuDialog, useUi } from "@yomni/ui";

export default function CommandMenuPreview() {
  const [open, setOpen] = useState(false);
  const [last, setLast] = useState("");
  const en = useUi().locale === "en";
  return <div className="demo-inline"><Button onClick={() => setOpen(true)}>{en ? "Open command menu" : "打开命令菜单"}</Button>{last && <p>{last}</p>}
    <CommandMenuDialog open={open} onOpenChange={setOpen} title={en ? "Command menu" : "命令菜单"} placeholder={en ? "Search commands…" : "搜索命令…"} emptyLabel={en ? "No matching commands" : "没有匹配的命令"} suggestions={["new"]} suggestionsLabel={en ? "Recent" : "最近使用"} selectLabel={en ? "Select" : "选择"} closeLabel={en ? "Close" : "关闭"} tabsLabel={en ? "Command categories" : "命令类别"} tabsHintLabel={en ? "Tabs" : "分类"} tabs={[{ id: "all", label: en ? "All" : "全部" }, { id: "actions", label: en ? "Actions" : "操作", kind: "action" }, { id: "navigation", label: en ? "Go to" : "前往", kind: "navigation" }]} items={[
      { id: "new", label: en ? "New conversation" : "新对话", group: en ? "Actions" : "操作", kind: "action", keywords: ["new", "chat"], shortcut: "Ctrl+N" },
      { id: "settings", label: en ? "Settings" : "设置", group: en ? "Go to" : "导航", kind: "navigation", keywords: ["preferences"] },
      { id: "plugins", label: en ? "Plugins" : "插件", group: en ? "Go to" : "导航", kind: "navigation", keywords: ["extensions"] },
      {
        id: "transcript",
        label: en ? "Verify the full command output in the Todo project and confirm the results" : "在 Todo 项目中验证完整的命令输出，并确认每一轮的运行结果",
        description: en ? "Todo project" : "Todo 项目",
        excerpt: `…${"0123456789".repeat(6)} [Line_2250] ${"abc123".repeat(16)}…`,
        group: en ? "Conversations" : "对话",
        kind: "conversation",
      },
      ...["Alpha", "Beta"].flatMap(project => ["Reply", "First", "Second"].map(match => ({
        id: `${project}-${match}`,
        label: match === "Reply" ? (en ? "Assistant" : "助手") : (en ? "Tool result" : "工具结果"),
        excerpt: `${match} GROUPED_NEEDLE`,
        group: en ? "Conversations" : "对话",
        kind: "conversation" as const,
        subgroup: { id: project, label: en ? "Codex conversation" : "同名 Codex 会话", description: project },
      }))),
    ]} onSelect={item => setLast(item.label)} />
  </div>;
}
