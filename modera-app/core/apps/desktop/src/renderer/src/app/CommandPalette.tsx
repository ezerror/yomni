import { useEffect, useMemo, useRef, useState } from "react";
import type { PluginCommandDescriptor } from "@modera/contracts";
import "./command-palette.css";

type Command = { id: string; title: string; category: string; keywords: readonly string[]; run: () => Promise<void> | void };

export function CommandPalette({ projectId, sessionId, commands }: { projectId: string; sessionId: string; commands: readonly Command[] }): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pluginCommands, setPluginCommands] = useState<readonly PluginCommandDescriptor[]>([]);
  const input = useRef<HTMLInputElement>(null);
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
    const refresh = () => { void window.modera.plugins.commandList(projectId).then(items => { if (alive) setPluginCommands(items); }).catch(cause => { if (alive) setError(String(cause)); }); };
    refresh();
    const unsubscribe = window.modera.plugins.onUiChanged(refresh);
    requestAnimationFrame(() => input.current?.focus());
    return () => { alive = false; unsubscribe(); };
  }, [open, projectId]);
  const all = useMemo<Command[]>(() => [...commands, ...pluginCommands.map(item => ({
    id: item.id, title: item.title, category: item.category ?? item.owner, keywords: item.keywords,
    run: () => window.modera.plugins.commandExecute({ id: item.id, projectId, sessionId }),
  }))], [commands, pluginCommands, projectId, sessionId]);
  const results = useMemo(() => {
    const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return all.filter(item => words.every(word => [item.title, item.category, item.id, ...item.keywords].some(text => text.toLocaleLowerCase().includes(word))));
  }, [all, query]);
  if (!open) return null;
  const close = () => { setOpen(false); setQuery(""); setSelected(0); setError(""); };
  const run = async (command: Command) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await command.run(); close(); } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  return <div className="command-palette-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
    <section className="command-palette" role="dialog" aria-modal="true" aria-label="命令面板">
      <input ref={input} aria-label="搜索命令" placeholder="搜索命令…" value={query} onChange={event => { setQuery(event.target.value); setSelected(0); }} onKeyDown={event => {
        if (event.key === "Escape") close();
        if (event.key === "ArrowDown") { event.preventDefault(); setSelected(index => Math.min(index + 1, results.length - 1)); }
        if (event.key === "ArrowUp") { event.preventDefault(); setSelected(index => Math.max(0, index - 1)); }
        if (event.key === "Enter" && results[selected]) { event.preventDefault(); void run(results[selected]); }
      }} />
      <div className="command-palette-results" role="listbox" aria-label="命令">
        {results.map((item, index) => <button key={item.id} type="button" role="option" aria-selected={index === selected} disabled={busy} onMouseEnter={() => setSelected(index)} onClick={() => void run(item)}><span>{item.title}</span><small>{item.category}</small></button>)}
        {!results.length && <p>没有匹配的命令</p>}
      </div>
      {error && <p role="alert" className="command-palette-error">{error}</p>}
      <footer>↑↓ 选择 · Enter 执行 · Esc 关闭</footer>
    </section>
  </div>;
}
