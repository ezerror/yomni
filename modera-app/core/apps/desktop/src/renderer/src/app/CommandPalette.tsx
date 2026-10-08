import { CommandMenuDialog, type CommandMenuItem } from "@modera/ui";
import { useEffect, useMemo, useState } from "react";
import type { PluginCommandDescriptor } from "@modera/contracts";

type Command = { id: string; title: string; category: string; keywords: readonly string[]; run: () => Promise<void> | void };
const RECENT_KEY = "modera:recent-commands";

function readRecent(): string[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 5) : []; }
  catch { return []; }
}

export function CommandPalette({ projectId, sessionId, commands }: { projectId: string; sessionId: string; commands: readonly Command[] }): React.JSX.Element {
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
  const all = useMemo<Command[]>(() => [...commands, ...pluginCommands.map(item => ({
    id: item.id, title: item.title, category: item.category ?? item.owner, keywords: item.keywords,
    run: () => window.modera.plugins.commandExecute({ id: item.id, projectId, sessionId }),
  }))], [commands, pluginCommands, projectId, sessionId]);
  const items = useMemo<CommandMenuItem[]>(() => all.map(command => ({
    id: command.id, label: command.title, group: command.category, keywords: command.keywords,
  })), [all]);
  return <CommandMenuDialog
    open={open}
    onOpenChange={setOpen}
    title="命令面板"
    items={items}
    suggestions={recent}
    suggestionsLabel="最近使用"
    placeholder="搜索命令…"
    emptyLabel="没有匹配的命令"
    selectLabel="选择"
    closeLabel="关闭"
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
