import { CommandMenuDialog, type CommandMenuItem } from "@modera/ui";
import { useEffect, useMemo, useState } from "react";
import type { PluginCommandDescriptor, PluginUiDescriptor } from "@modera/contracts";
import { useTranslation } from "react-i18next";
import { usePluginUi } from "../features/plugin-ui/PluginUiProvider";
import { usePanels } from "../features/panels/PanelProvider";
import { collectCommands, type HostCommand } from "./command-catalog";

const RECENT_KEY = "modera:recent-commands";

function readRecent(): string[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 5) : []; }
  catch { return []; }
}

export function CommandPalette({ projectId, sessionId, commands, workbenches, onWorkbench }: { projectId: string; sessionId: string; commands: readonly HostCommand[]; workbenches: readonly (PluginUiDescriptor & { scopeProjectId: string })[]; onWorkbench: (id: string) => void }): React.JSX.Element {
  const { i18n } = useTranslation("core");
  const { descriptors } = usePluginUi();
  const panels = usePanels();
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState(readRecent);
  const [pluginCommands, setPluginCommands] = useState<readonly PluginCommandDescriptor[]>([]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === "k" || (event.shiftKey && event.key.toLowerCase() === "p"))) {
        event.preventDefault(); setOpen(value => !value);
      }
    };
    const show = () => setOpen(true);
    window.addEventListener("keydown", key);
    window.addEventListener("modera:open-command-palette", show);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("modera:open-command-palette", show); };
  }, []);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const refresh = () => { void window.modera.plugins.commandList(projectId).then(items => { if (alive) setPluginCommands(items); }).catch(() => { if (alive) setPluginCommands([]); }); };
    refresh();
    const unsubscribe = window.modera.plugins.onUiChanged(refresh);
    return () => { alive = false; unsubscribe(); };
  }, [open, projectId]);
  const all = useMemo(() => collectCommands({
    builtins: commands, pluginCommands, workbenches, panels: descriptors, language: i18n.language,
    runPlugin: id => window.modera.plugins.commandExecute({ id, projectId, sessionId }),
    openWorkbench: onWorkbench,
    openPanel: (id, title) => { onWorkbench("home"); panels.open(id, title); },
  }), [commands, pluginCommands, workbenches, descriptors, i18n.language, projectId, sessionId, onWorkbench, panels.open]);
  const items = useMemo<CommandMenuItem[]>(() => all.map(command => ({
    id: command.id, label: command.title, group: command.category, keywords: command.keywords, kind: command.kind,
  })), [all]);
  const zh = i18n.language.startsWith("zh");
  const tabs = useMemo(() => [
    { id: "all", label: zh ? "全部" : "All" },
    { id: "actions", label: zh ? "操作" : "Actions", kind: "action" as const },
    { id: "navigation", label: zh ? "前往" : "Go to", kind: "navigation" as const },
    ...(items.some(item => item.kind === "help") ? [{ id: "help", label: zh ? "帮助" : "Help", kind: "help" as const }] : []),
  ], [zh, items]);
  return <CommandMenuDialog
    open={open}
    onOpenChange={setOpen}
    title="命令面板"
    items={items}
    tabs={tabs}
    tabsLabel={zh ? "命令类别" : "Command categories"}
    tabsHintLabel={zh ? "分类" : "Tabs"}
    suggestions={recent}
    suggestionsLabel={zh ? "最近使用" : "Recent"}
    placeholder={zh ? "搜索命令…" : "Search commands…"}
    emptyLabel={zh ? "没有匹配的命令" : "No matching commands"}
    selectLabel={zh ? "选择" : "Select"}
    closeLabel={zh ? "关闭" : "Close"}
    onSelect={async item => {
      const command = all.find(entry => entry.id === item.id);
      if (!command) throw new Error("命令不可用");
      await command.run();
      const next = [item.id, ...recent.filter(id => id !== item.id)].slice(0, 5);
      setRecent(next);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* Storage can be unavailable. */ }
    }}
  />;
}
