import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { yomni } from "@yomni/plugin-sdk";
import type { PluginSurfaceSnapshot } from "@yomni/contracts";
import type { AgentSessionHistoryAction, AgentSessionHistoryEntry, AgentSessionHistoryQuery } from "@yomni/contracts/model-cli";
import type { ModelConversationOption } from "@yomni/contracts/model-profiles";
import { AGENT_SESSION_HISTORY_DRAG_TYPE, AGENT_SESSION_HISTORY_OPEN_TOPIC } from "@yomni/contracts/model-cli";
import { Button, Dialog, IconButton, Input, Menu, Select, Tooltip, UiProvider, type MenuItem } from "@yomni/ui";
import { ArrowDownUp, ChevronDown, ChevronLeft, ChevronRight, Copy, GitBranch, ListFilter, Play, RefreshCw, Search } from "@yomni/ui/icons";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import type { HistoryPanelEffect, HistoryPanelView } from "../src/session-history-panel";
import type { MessageCursor } from "../src/session-history-page";
import { readOriginalPrompt } from "../src/session-history-prompt";
import { clipHistoryText, historyReadableMessage } from "../src/session-history-text";
import "./style.css";

type Translate = (en: string, zh: string) => string;
type Group = "project" | "folder" | "agent";
type Options = { scope: NonNullable<AgentSessionHistoryQuery["scope"]>; group: Group; agents?: string[]; hideEmpty: boolean; sort: "updated" | "created"; searchSort: "relevance" | "updated" };
const storageKey = "yomni.agent-session-history.options.v1";
const defaults: Options = { scope: "workspace", group: "project", hideEmpty: false, sort: "updated", searchSort: "relevance" };
const scopes = ["workspace", "project", "all"] as const;
const groups = ["project", "folder", "agent"] as const;
const labels: Record<string, string> = {
  antigravity: "Antigravity", claude: "Claude", cline: "Cline", codebuddy: "CodeBuddy", codex: "Codex",
  copilot: "Copilot", cursor: "Cursor", devin: "Devin", droid: "Droid", gemini: "Gemini", grok: "Grok",
  hermes: "Hermes", jcode: "jcode", kimi: "Kimi", kiro: "Kiro", muse: "Muse", omp: "OMP", openclaw: "OpenClaw",
  opencode: "OpenCode", pi: "Pi", "prime-agent": "Prime Agent", qoder: "Qoder", rovo: "Rovo Dev", zcode: "ZCode",
};
function options(): Options {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null") as Partial<Options> | null;
    return {
      ...defaults,
      ...(saved?.scope && scopes.includes(saved.scope) ? { scope: saved.scope } : {}),
      ...(saved?.group && groups.includes(saved.group) ? { group: saved.group } : {}),
      ...(Array.isArray(saved?.agents) ? { agents: saved.agents.filter((id) => typeof id === "string" && id in labels) } : {}),
      hideEmpty: saved?.hideEmpty === true,
      sort: saved?.sort === "created" ? "created" : "updated",
      searchSort: saved?.searchSort === "updated" ? "updated" : "relevance",
    };
  } catch { return defaults; }
}
function actionLabels(t: Translate): Record<AgentSessionHistoryAction, string> {
  return {
    continue: t("Continue original session", "继续原会话"),
    "jump-workspace": t("Go to original workspace", "跳转到原工作区"),
    resume: t("Continue in terminal", "在终端继续原会话"), "copy-command": t("Copy resume command", "复制恢复命令"),
    "copy-id": t("Copy session ID", "复制会话 ID"), "copy-path": t("Copy log path", "复制日志路径"),
    "open-log": t("Open log", "打开日志"), "reveal-log": t("Show log folder", "定位日志目录"),
    "open-workspace": t("Open working directory", "打开工作目录"), delete: t("Delete transcript", "删除会话记录"),
    "resume-chat": t("Continue in chat", "在聊天中继续"),
    "fork-terminal": t("Copy to new terminal", "复制到新终端"),
    handoff: t("Hand off to a new chat", "交接到新聊天"),
  };
}
const actionGroups: readonly (readonly AgentSessionHistoryAction[])[] = [
  ["jump-workspace", "resume-chat", "resume", "fork-terminal", "handoff"],
  ["open-log", "reveal-log", "open-workspace"],
  ["copy-command", "copy-id", "copy-path"],
  ["delete"],
];

type PanelDetails = NonNullable<HistoryPanelView["details"]>;
type PageAction = (value: MessageCursor & { key: string }) => void;

function hasPages({ window }: PanelDetails) {
  return !!window && (window.start > 0 || window.end < window.total);
}

function HistoryPager({ details, busy, onPage, t }: {
  details: PanelDetails; busy: boolean; onPage: PageAction; t: Translate;
}) {
  if (!details.window || !hasPages(details)) return null;
  const { start, end, total, version } = details.window;
  const key = details.entry.key;
  const older = t("Older messages", "较早消息");
  const newer = t("Newer messages", "较新消息");
  return <div className="history-message-pager">
    <Tooltip content={older}>
      <IconButton className="history-icon-button" variant="quiet" size="icon" aria-label={older}
        disabled={busy || start === 0} onClick={() => onPage({ key, version, before: start })}>
        <ChevronLeft size={14} aria-hidden="true" />
      </IconButton>
    </Tooltip>
    <span aria-live="polite">{start + 1 === end ? end : (start + 1) + "–" + end} / {total}</span>
    <Tooltip content={newer}>
      <IconButton className="history-icon-button" variant="quiet" size="icon" aria-label={newer}
        disabled={busy || end === total} onClick={() => onPage({ key, version, after: end })}>
        <ChevronRight size={14} aria-hidden="true" />
      </IconButton>
    </Tooltip>
  </div>;
}

function HistoryExcerpt({ text, shortened, t }: { text: string; shortened: boolean | undefined; t: Translate }) {
  const [expanded, setExpanded] = useState(false);
  const [canExpand, setCanExpand] = useState(false);
  const paragraph = useRef<HTMLParagraphElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const element = paragraph.current;
    if (!element || expanded) return;
    const measure = () => setCanExpand(text.length > 2_000 || element.scrollHeight - element.clientHeight > 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [expanded, text]);
  return <>
    <p ref={paragraph} id={id} className={expanded ? undefined : "history-excerpt"}>{expanded ? text : clipHistoryText(text, 2_000)}</p>
    {shortened && <span className="history-shortened">{t("Preview shortened", "预览已截短")}</span>}
    {canExpand && <Button size="small" variant="quiet" className="history-text-toggle"
      aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? t("Show less", "收起") : t("Show more", "展开")}
    </Button>}
  </>;
}

function HistoryDetails({ details, branch, id, actionName, busy, onAction, onPage, onSubagent, subagent, copyPrompt, onError, t }: {
  details: NonNullable<HistoryPanelView["details"]>;
  branch: string;
  id: string;
  actionName: Record<AgentSessionHistoryAction, string>;
  busy: boolean;
  onAction: (action: AgentSessionHistoryAction) => void;
  onPage: PageAction;
  onSubagent: (key: string) => void;
  subagent: HistoryPanelView["subagent"];
  onError: () => void;
  copyPrompt: (details: PanelDetails) => Promise<void>;
  t: Translate;
}) {
  const [showEarlier, setShowEarlier] = useState(false);
  const paged = hasPages(details);
  const firstPrompt = historyReadableMessage(details.firstPrompt);
  const messages = details.messages.flatMap((message, index) => {
    const text = historyReadableMessage(message.text);
    return text ? [{ ...message, text, index }] : [];
  });
  const listId = useId();
  return <div className="history-details" id={id}>
    {(details.entry.cwd || branch) && <div className="history-location">
      {branch && <span className="history-branch"><GitBranch size={13} aria-hidden="true" /><span>{branch}</span></span>}
      {details.entry.cwd && <p className="history-path">{details.entry.cwd}</p>}
    </div>}
    {details.actions.includes("continue") && <div className="history-detail-actions">
      <Button size="small" disabled={busy} onClick={() => onAction("continue")}>
        <Play size={13} aria-hidden="true" />{actionName.continue}
      </Button>
    </div>}
    {(firstPrompt || details.firstPromptShortened) && <section className="history-detail-section">
      <header className="history-detail-heading">
        <h3>{t("First prompt", "首次提问")}</h3>
        <Tooltip content={t("Copy original prompt", "复制原始提问")}>
          <IconButton className="history-detail-copy" variant="quiet" size="icon" aria-label={t("Copy original prompt", "复制原始提问")}
            disabled={busy} onClick={() => void copyPrompt(details).catch(onError)}><Copy size={13} aria-hidden="true" /></IconButton>
        </Tooltip>
      </header>
      <div className="history-prompt"><HistoryExcerpt key={details.window?.version}
        text={firstPrompt ?? ""} shortened={details.firstPromptShortened} t={t} /></div>
    </section>}
    {(messages.length > 0 || paged) && <section className="history-detail-section">
      <header className="history-detail-heading">
        <h3>{paged ? t("Messages", "消息") : t("Recent messages", "近期消息")}</h3>
        {paged ? <HistoryPager details={details} onPage={onPage} busy={busy} t={t} /> : messages.length > 3 && <Button size="small" variant="quiet" className="history-text-toggle"
          aria-controls={listId} aria-expanded={showEarlier} onClick={() => setShowEarlier(!showEarlier)}>
          {showEarlier ? t("Show fewer", "收起较早消息") : t("Show earlier", "显示较早消息")}
        </Button>}
      </header>
      <ul className="history-messages" id={listId}>
        {(paged || showEarlier ? messages : messages.slice(-3)).map((message) => <li
          key={details.window?.version + "-" + ((details.window?.start ?? 0) + message.index)}>
          <span>{message.role === "user" ? t("You", "你") : labels[details.entry.agent] ?? details.entry.agent}</span>
          <HistoryExcerpt text={message.text} shortened={message.shortened} t={t} />
        </li>)}
      </ul>
    </section>}
    {!!details.subagents.length && <section className="history-detail-section">
      <header className="history-detail-heading"><h3>{t("Subagents", "子代理")}</h3></header>
      <ul className="history-messages">
        {details.subagents.map((child) => <li key={child.key}>
          <Button size="small" variant="quiet" aria-expanded={subagent?.entry.key === child.key}
            onClick={() => onSubagent(child.key)}>{child.title ?? t("Untitled session", "未命名会话")}</Button>
          {subagent?.entry.key === child.key && <HistoryPager details={subagent} onPage={onPage} busy={busy} t={t} />}
          {subagent?.entry.key === child.key && subagent.messages.map((item, index) => {
            const text = historyReadableMessage(item.text);
            return text && <div key={subagent.window?.version + "-" + ((subagent.window?.start ?? 0) + index)}>
              <HistoryExcerpt text={text} shortened={item.shortened} t={t} />
            </div>;
          })}
        </li>)}
      </ul>
    </section>}
  </div>;
}
function relativeTime(value: string, locale: string) {
  const elapsed = Math.round((Date.parse(value) - Date.now()) / 60000);
  if (!Number.isFinite(elapsed)) return "";
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (Math.abs(elapsed) < 60) return format.format(elapsed, "minute");
  if (Math.abs(elapsed) < 1440) return format.format(Math.round(elapsed / 60), "hour");
  if (Math.abs(elapsed) < 7 * 1440) return format.format(Math.round(elapsed / 1440), "day");
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(value));
}

export function SessionHistory({ example }: {
  example?: { locale: string; records: readonly NonNullable<HistoryPanelView["details"]>[] };
}) {
  const [snapshot, setSnapshot] = useState<PluginSurfaceSnapshot>();
  const [settings, setSettings] = useState(() => example ? defaults : options());
  const [selectedExample, setSelectedExample] = useState<string>();
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [deleting, setDeleting] = useState<AgentSessionHistoryEntry>();
  const [handoff, setHandoff] = useState<AgentSessionHistoryEntry>();
  const [handoffModel, setHandoffModel] = useState("default");
  const [handoffModels, setHandoffModels] = useState<readonly ModelConversationOption[]>([]);
  const [log, setLog] = useState<Extract<HistoryPanelEffect, { log: string }>>();
  const command = useRef(Promise.resolve());
  const version = useRef(0);
  const locale = example?.locale || snapshot?.locale || navigator.language || "en";
  const t: Translate = (en, zh) => locale.startsWith("zh") ? zh : en;
  const needle = search.trim().toLowerCase();
  const sampleRecords = example?.records.filter(({ entry }) =>
    (!settings.agents || settings.agents.includes(entry.agent)) &&
    (!settings.hideEmpty || !!entry.messageCount) &&
    [entry.title, entry.preview, entry.agent].some((part) => part?.toLowerCase().includes(needle)),
  );
  const details = sampleRecords?.find(({ entry }) => entry.key === selectedExample);
  const data: HistoryPanelView | undefined = example && sampleRecords ? {
    agents: [...new Set(example.records.map(({ entry }) => entry.agent))],
    entries: sampleRecords.map(({ entry }) => entry).sort((a, b) => settings.sort === "created"
      ? (b.createdAt ?? b.updatedAt).localeCompare(a.createdAt ?? a.updatedAt)
      : b.updatedAt.localeCompare(a.updatedAt)),
    ...(details ? { details } : {}),
    total: sampleRecords.length,
    localWorkspace: true,
    partial: false,
  } : snapshot?.view.data as HistoryPanelView | undefined;
  const actionName = actionLabels(t);
  const loadProblem = loadFailed || data?.failed ? "failed" : data?.partial && !data.loading ? "partial" : undefined;

  useEffect(() => {
    if (!loadProblem) return;
    const zh = locale.startsWith("zh");
    const text = loadProblem === "failed"
      ? (zh ? "无法读取代理会话历史，请刷新重试。" : "Could not read agent session history. Refresh to retry.")
      : (zh ? "部分记录来源无法读取，刷新后可重试。" : "Some history sources could not be read. Refresh to retry.");
    void yomni.toast.show({ key: "session-history-load", text, level: loadProblem === "failed" ? "error" : "warning" })
      .catch((cause) => console.warn("Could not show the history status", cause));
  }, [loadProblem, locale]);

  const showError = (text: string) => {
    void yomni.toast.show({ key: "session-history-action", level: "error", text, durationMs: 6000 })
      .catch((cause) => console.warn("Could not show the history operation error", cause));
  };
  function copyPrompt(details: PanelDetails) {
    if (example) return navigator.clipboard.writeText(details.firstPrompt ?? "");
    const next = command.current.then(async () => {
      setBusy("copy-prompt");
      try {
        const text = await readOriginalPrompt(details, async (request) => {
          const result = await yomni.action("prompt-chunk", JSON.stringify(request));
          return (result.view.data as HistoryPanelView | undefined)?.promptChunk;
        });
        await yomni.copyText(text);
        void yomni.toast.show({ level: "success", text: t("Copied", "已复制") }).catch(() => {});
      } finally {
        setBusy(undefined);
      }
    });
    command.current = next.catch(() => {});
    return next;
  }

  const refreshSnapshot = async () => {
    const current = ++version.current;
    try {
      const next = await yomni.snapshot();
      if (current === version.current) {
        setSnapshot(next);
        setLoadFailed(false);
      }
    } catch {
      if (current === version.current) setLoadFailed(true);
    }
  };
  useEffect(() => {
    if (example) return;
    const changed = yomni.onChanged(() => { void refreshSnapshot(); });
    const theme = yomni.onThemeChanged((value) => setSnapshot((old) => old ? { ...old, theme: value } : old));
    void yomni.ready().then(refreshSnapshot).catch(() => setLoadFailed(true));
    return () => { changed(); theme(); version.current++; };
  }, [!!example]);


  function act(id: string, value?: string, errorText = t("Could not complete the action. Try again.", "操作未完成，请重试。")) {
    if (example) {
      if (id === "details" || id === "close-details") setSelectedExample(value);
      return Promise.resolve();
    }
    const next = command.current.then(async () => {
      const current = ++version.current;
      setBusy(id);
      try {
        const result = await yomni.action(id, value);
        if (current === version.current) {
          setSnapshot(result);
          setLoadFailed(false);
        }
        const effect = (result.view.data as HistoryPanelView | undefined)?.effect;
        if (effect && id === "session-action") {
          if ("text" in effect) await yomni.copyText(effect.text);
          if ("conversationId" in effect) {
            if (effect.projectId) {
              const accepted = await yomni.services.call("windowDelivery", "deliver", {
                topic: AGENT_SESSION_HISTORY_OPEN_TOPIC,
                payload: { sessionId: effect.conversationId, projectId: effect.projectId },
              });
              if (accepted !== true) throw new Error("The conversation workspace could not be opened.");
            } else {
              await yomni.openConversation(effect.conversationId);
            }
          }
          if ("log" in effect) setLog(effect);
        }
      } catch (cause) {
        console.warn("Agent session history action failed", cause);
        showError(errorText);
      } finally {
        setBusy(undefined);
      }
    });
    command.current = next;
    return next;
  }
  const loaded = !!snapshot;
  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch { /* ephemeral surface */ }
    const timer = setTimeout(() => void act("query", JSON.stringify({
      scope: settings.scope, text: search.trim(), agents: settings.agents, hideEmpty: settings.hideEmpty,
      sort: search.trim() ? settings.searchSort : settings.sort,
    })), 180);
    return () => clearTimeout(timer);
  }, [loaded, settings.scope, settings.agents, settings.hideEmpty, settings.sort, settings.searchSort, search]);

  const rowAction = (entry: AgentSessionHistoryEntry, action: AgentSessionHistoryAction) => {
    if (action === "delete") { setDeleting(entry); return; }
    if (action === "handoff") {
      setHandoff(entry);
      setHandoffModel("default");
      void yomni.services.call<readonly ModelConversationOption[]>("modelProfiles", "conversationOptions", {})
        .then(setHandoffModels).catch(() => setHandoffModels([]));
      return;
    }
    const resume = action === "continue" || action === "resume-chat" || action === "resume" || action === "fork-terminal";
    void act("session-action", JSON.stringify({ key: entry.key, action }), resume
      ? t("Could not continue this session. Check that the agent and original workspace are available.", "无法继续此会话。请确认代理和原工作区可用。")
      : undefined);
  };
  const toggleAgent = (id: string) => setSettings((old) => {
    const selected = new Set(old.agents ?? data?.agents ?? []);
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    return { ...old, agents: [...selected] };
  });
  const groupLabel = { project: t("Project", "项目"), folder: t("Folder", "目录"), agent: t("Agent", "代理") };
  const scopeLabel = { workspace: t("Workspace", "工作区"), project: groupLabel.project, all: t("All", "全部") };
  const sortLabel = { updated: t("Last updated", "最近更新"), created: t("Created", "创建时间"), relevance: t("Best match", "最佳匹配") };
  const sort = search.trim() ? settings.searchSort : settings.sort;
  const sortItems: MenuItem[] = search.trim()
    ? [{ label: sortLabel.relevance, checked: sort === "relevance", onSelect: () => setSettings({ ...settings, searchSort: "relevance" }) },
      { label: t("Newest", "最新"), checked: sort === "updated", onSelect: () => setSettings({ ...settings, searchSort: "updated" }) }]
    : (["updated", "created"] as const).map((item) => ({ label: sortLabel[item], checked: sort === item, onSelect: () => setSettings({ ...settings, sort: item }) }));
  const filters: MenuItem[] = [
    { label: t("Agents", "代理"), submenuWidth: 155, children: [
      { label: t("Select all", "全选"), onSelect: () => setSettings({ ...settings, agents: [...(data?.agents ?? [])] }) },
      { label: t("Clear selection", "清空选择"), onSelect: () => setSettings({ ...settings, agents: [] }) },
      ...(data?.agents ?? []).map((id, index) => ({ label: labels[id] ?? id, checked: !settings.agents || settings.agents.includes(id), separatorBefore: index === 0, onSelect: () => toggleAgent(id) })),
    ] },
    { label: t("Group by", "分组"), children: groups.map((group) => ({ label: groupLabel[group], checked: settings.group === group, onSelect: () => setSettings({ ...settings, group }) })) },
    { label: t("Hide empty sessions", "隐藏空会话"), checked: settings.hideEmpty, onSelect: () => setSettings({ ...settings, hideEmpty: !settings.hideEmpty }) },
    { label: t("Reset view", "重置视图"), separatorBefore: true, onSelect: () => setSettings(defaults) },
  ];
  const grouped = new Map<string, AgentSessionHistoryEntry[]>();
  for (const entry of data?.entries ?? []) {
    const group = settings.group === "agent" ? labels[entry.agent] ?? entry.agent
      : settings.group === "folder" ? entry.cwd ?? t("Unknown folder", "未知目录")
        : entry.project ?? t("Other projects", "其他项目");
    const list = grouped.get(group) ?? [];
    if (!grouped.has(group)) grouped.set(group, list);
    list.push(entry);
  }
  const colors = Object.fromEntries(Object.entries(snapshot?.theme?.colors ?? {}).map(([key, value]) => ["--yomni-" + key, value])) as CSSProperties;
  const scanning = busy === "refresh" || data?.loading || !data && !loadFailed;
  const title = t("Agent Session History", "代理会话历史");
  const count = data?.total ?? 0;
  const countLabel = locale.startsWith("zh") ? count + " 个会话" : count + (count === 1 ? " session" : " sessions");

  return <UiProvider {...(example ? { inheritTheme: true } : { theme: snapshot?.theme?.mode ?? "light", style: colors })} density="compact">
    <main className="history" aria-label={title}>
      <header className="history-tools">
        <div className="history-search">
          <Input label={t("Search sessions", "搜索会话")} hideLabel placeholder={t("Search sessions", "搜索会话")} value={search}
            maxLength={240} onChange={setSearch} leftIcon={<Search size={14} aria-hidden="true" />}
            onKeyDown={(event) => { if (event.key === "Escape" && search) { event.stopPropagation(); setSearch(""); } }} />
          <Menu className="history-icon-menu" size="compact" popupAlign="end" items={filters} label={t("View options", "视图选项")} triggerContent={<ListFilter size={15} aria-hidden="true" />} />
          <Tooltip content={t("Refresh session history", "刷新会话历史")}>
            <IconButton className="history-icon-button" variant="quiet" size="icon" aria-label={t("Refresh session history", "刷新会话历史")} disabled={!!busy} onClick={() => void act("refresh")}><RefreshCw size={15} aria-hidden="true" /></IconButton>
          </Tooltip>
        </div>
        <div className="history-controls">
          <div className="history-scopes" role="group" aria-label={t("History scope", "历史范围")}>
            {scopes.map((scope) => <Button key={scope} size="small" variant="quiet" aria-pressed={settings.scope === scope}
              onClick={() => setSettings({ ...settings, scope })}>{scopeLabel[scope]}</Button>)}
          </div>
          {data && !data.failed && <div className="history-results">
            {(!scanning || count > 0) && <span role={scanning ? undefined : "status"}>{countLabel}</span>}
            <Menu className="history-sort" size="compact" popupAlign="end" items={sortItems}
              label={t("Sort sessions", "排序会话") + " · " + sortLabel[sort]}
              triggerContent={<><span>{sortLabel[sort]}</span><ChevronDown className="history-sort-chevron" size={13} aria-hidden="true" />
                <ArrowDownUp className="history-sort-icon" size={14} aria-hidden="true" /></>} />
          </div>}
        </div>
      </header>
      {scanning && <p className="history-status" role="status">{t("Scanning session history…", "正在扫描会话历史…")}</p>}
      <div className="history-scroll" aria-busy={busy === "query" || busy === "refresh"}>
        {data && !data.failed && !scanning && data.total === 0 && <p className="history-empty">{settings.agents?.length === 0
          ? t("No agents selected", "未选择代理") : search.trim() ? t("No matching sessions", "没有匹配的会话") : t("No session history in this scope", "此范围内没有会话记录")}</p>}
        {[...grouped].map(([group, entries]) => <section key={group} aria-label={group}>
          <Button className="history-group" variant="quiet" aria-expanded={!collapsed.has(group)}
            onClick={() => setCollapsed((old) => { const next = new Set(old); if (next.has(group)) next.delete(group); else next.add(group); return next; })}>
            {collapsed.has(group) ? <ChevronRight size={13} /> : <ChevronDown size={13} />} <span>{group}</span>
          </Button>
          {!collapsed.has(group) && <ul className="history-list">
            {entries.map((entry) => {
              const title = entry.title ?? t("Untitled session", "未命名会话");
              const details = data?.details?.entry.key === entry.key ? data.details : undefined;
              const actions = entry.actions ?? [];
              const menuGroups = actionGroups.map((group) => group.filter((action) => actions.includes(action))).filter((group) => group.length);
              const detailsId = details ? "details-" + entry.key : undefined;
              const detailsLabel = details ? t("Collapse session details", "收起会话详情") : t("Expand session details", "展开会话详情");
              const toggleDetails = () => void act(details ? "close-details" : "details", entry.key);
              const preview = entry.match ?? (entry.previewRole === "user" && entry.preview?.startsWith(title) ? undefined : entry.preview);
              const previewLabel = entry.match ? t("Match", "匹配") : entry.previewRole === "user" ? t("You", "你") : t("Agent", "代理");
              const branch = [entry.worktree, entry.branch].filter((value, index, values) => value && values.indexOf(value) === index).join(" · ");
              const count = entry.messageCount;
              const messageCount = count === undefined ? "" : locale.startsWith("zh") ? count + " 条消息" : count + (count === 1 ? " message" : " messages");
              return <li key={entry.key} className="history-row" data-expanded={!!details}
                draggable={actions.includes("resume") && !!entry.currentWorktree}
                onDragStart={(event) => {
                  if (!actions.includes("resume") || !entry.currentWorktree || (event.target as Element).closest(".history-row-actions, .history-details")) {
                    event.preventDefault();
                    return;
                  }
                  event.dataTransfer.effectAllowed = "copy";
                  event.dataTransfer.setData(AGENT_SESSION_HISTORY_DRAG_TYPE, entry.key);
                }}>
                <div className="history-row-head">
                  <Button variant="quiet" className="history-row-toggle" aria-expanded={!!details} aria-controls={detailsId} onClick={toggleDetails}>
                    <ModelBrandIcon model={entry.agent === "codex" ? "openai" : entry.agent} size={15} className="history-agent-icon" />
                    <span className="history-title">{title}</span>
                  </Button>
                  <div className="history-row-actions">
                    {!details && actions.includes("continue") && <div className="history-row-shortcuts">
                      <Tooltip content={actionName.continue}>
                        <IconButton className="history-row-action" size="icon" variant="quiet" disabled={!!busy}
                          aria-label={actionName.continue + " · " + title} onClick={() => rowAction(entry, "continue")}>
                          <Play size={14} aria-hidden="true" />
                        </IconButton>
                      </Tooltip>
                    </div>}
                    <Tooltip content={detailsLabel}>
                      <IconButton className="history-row-action history-details-trigger" size="icon" variant="quiet" tabIndex={-1}
                        aria-label={detailsLabel + " · " + title} aria-expanded={!!details} aria-controls={detailsId} onClick={toggleDetails}>
                        <ChevronDown size={14} aria-hidden="true" />
                      </IconButton>
                    </Tooltip>
                    <Menu className="history-icon-menu history-row-menu" size="compact" popupAlign="end" disabled={!!busy} label={t("Session actions for ", "会话操作：") + title}
                      items={menuGroups.flatMap((group, index) => group.map((action, item) => ({
                        label: actionName[action], separatorBefore: index > 0 && item === 0,
                        onSelect: () => rowAction(entry, action),
                      })))} />
                  </div>
                </div>
                <div className="history-row-copy">
                  {!details && preview && <p className={entry.match ? "history-preview history-match" : "history-preview"}>
                    <span>{previewLabel}{locale.startsWith("zh") ? "：" : ": "}</span>{preview}
                  </p>}
                  <div className="history-meta">
                    <span className="history-agent">{labels[entry.agent] ?? entry.agent}</span>
                    {messageCount && <span>{messageCount}</span>}
                    {entry.model && <span className="history-model">{entry.model}</span>}
                    {!details && settings.scope !== "workspace" && branch && <span className="history-branch"><GitBranch size={12} aria-hidden="true" /><span>{branch}</span></span>}
                    <time dateTime={entry.updatedAt}>{relativeTime(entry.updatedAt, locale)}</time>
                  </div>
                </div>
                {details && <HistoryDetails details={details} branch={branch} id={"details-" + entry.key}
                  actionName={actionName} busy={!!busy} onAction={(action) => rowAction(entry, action)}
                  onPage={(value) => void act("message-page", JSON.stringify(value))}
                  onSubagent={(key) => void act("subagent-details", key)} subagent={data?.subagent}
                  copyPrompt={copyPrompt} onError={() => { if (!example) showError(t("Could not copy the original prompt. Try again.", "无法复制原始提问，请重试。")); }} t={t} />}
              </li>;
            })}
          </ul>}
        </section>)}
        {data && data.entries.length < data.total && <Button size="small" variant="quiet" className="history-more" disabled={!!busy} onClick={() => void act("more")}>{t("Show more", "显示更多")}</Button>}
      </div>
      <Dialog open={!!handoff} onOpenChange={(open) => { if (!open) setHandoff(undefined); }} title={actionName.handoff} size="compact"
        footer={<><Button size="small" variant="quiet" onClick={() => setHandoff(undefined)}>{t("Cancel", "取消")}</Button>
          <Button size="small" disabled={!!busy} onClick={() => {
            if (!handoff) return;
            void act("session-action", JSON.stringify({ key: handoff.key, action: "handoff",
              ...(handoffModel === "default" ? {} : { modelId: handoffModel }),
            }));
            setHandoff(undefined);
          }}>{t("Open chat", "打开聊天")}</Button></>}>
        <Select label={t("Model", "模型")} value={handoffModel} onValueChange={setHandoffModel} options={[
          { value: "default", label: t("Default chat model", "默认聊天模型") },
          ...handoffModels.map((model) => ({ value: model.id, label: model.provider + " · " + model.name })),
        ]} />
      </Dialog>
      <Dialog open={!!deleting} onOpenChange={(open) => { if (!open) setDeleting(undefined); }} title={t("Delete transcript?", "删除会话记录？")} size="compact"
        footer={<><Button size="small" variant="quiet" onClick={() => setDeleting(undefined)}>{t("Cancel", "取消")}</Button>
          <Button size="small" onClick={() => { if (deleting) void act("session-action", JSON.stringify({ key: deleting.key, action: "delete" })); setDeleting(undefined); }}>{t("Delete", "删除")}</Button></>}>
        <p>{t("This permanently removes the archived transcript from disk.", "这会永久删除磁盘上的已归档会话记录。")}</p>
      </Dialog>
      <Dialog open={!!log} onOpenChange={(open) => { if (!open) setLog(undefined); }} title={t("Session log", "会话日志")} size="wide">
        {log?.truncated && <p>{t("Showing the start of this log. Use the log folder to open the full file.", "当前显示日志开头，可在日志目录中打开完整文件。")}</p>}
        <pre className="history-log">{log?.log}</pre>
      </Dialog>
    </main>
  </UiProvider>;
}
