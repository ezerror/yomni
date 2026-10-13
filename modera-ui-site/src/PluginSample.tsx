import { useState } from "react";
import { Blocks, Compass, Download, Folder, Globe, ListChecks, Plug, Puzzle, RefreshCw, Search, Sparkles } from "@modera/ui/icons";
import { Button, CatalogCard, CollectionToolbar, CardGrid, Dialog, DialogNotice, DialogSection, Input, ManageItem, ManageList, Select, Tabs, TabsList, TabsTrigger, type Locale } from "@modera/ui";
import { Form, FormItem, SettingsPage } from "@modera/ui/settings";
import PluginDetailSample from "./PluginDetailSample";
import PluginTrustSample, { roomPlugin } from "./PluginTrustSample";

type Kind = "plugin" | "mcp" | "skill";
type Extension = { id: string; name: string; zh: string; description: string; descriptionZh: string; kind: Kind; category: string; enabled: boolean; icon: typeof Blocks };
const market: Extension[] = [
  { id: "browser", name: "Browser", zh: "浏览器", description: "Read and interact with web pages.", descriptionZh: "浏览网页、读取页面并执行操作。", kind: "plugin", category: "web", enabled: true, icon: Compass },
  { id: "memory", name: "Memory", zh: "记忆", description: "Find and manage project knowledge.", descriptionZh: "检索和管理项目知识。", kind: "plugin", category: "knowledge", enabled: false, icon: Puzzle },
  { id: "editor", name: "External editor", zh: "外部编辑器", description: "Open the current project in your editor.", descriptionZh: "在编辑器中打开当前项目。", kind: "plugin", category: "development", enabled: false, icon: Blocks },
  { id: "tasks", name: "Task list", zh: "待办清单", description: "Track tasks and progress.", descriptionZh: "管理任务与完成进度。", kind: "plugin", category: "productivity", enabled: false, icon: ListChecks },
  { id: "files", name: "File manager", zh: "文件管理器", description: "Browse and edit project files.", descriptionZh: "浏览和编辑项目文件。", kind: "plugin", category: "files", enabled: true, icon: Folder },
  { id: "web", name: "Web search", zh: "网页搜索", description: "Search and retrieve public web pages.", descriptionZh: "搜索和读取公开网页。", kind: "plugin", category: "web", enabled: false, icon: Globe },
  { id: "review", name: "Review skill", zh: "审阅技能", description: "Review changes before publishing.", descriptionZh: "发布前审阅变更。", kind: "skill", category: "development", enabled: true, icon: Sparkles },
  { id: "lukas-room", name: "Luka's Room", zh: "卢卡的小屋", description: "Think and work with Luka in a cozy 3D room.", descriptionZh: "在温暖的 3D 洞穴小屋里，陪小狗卢卡一起思考、查资料和完成工作。", kind: "plugin", category: "appearance", enabled: false, icon: Sparkles },
];
const installed = [market[0]!, market[4]!, market[6]!, { id: "local-server", name: "Local MCP", zh: "本地 MCP", description: "Local tool server", descriptionZh: "本地工具服务", kind: "mcp" as const, category: "tools", enabled: false, icon: Plug }];

export default function PluginSample({ locale, view = "list", defaultPage = "installed" }: { locale: Locale; view?: "list" | "detail"; defaultPage?: "discover" | "installed" | "updates" }) {
  const en = locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  const [page, setPage] = useState<string>(defaultPage);
  const [kind, setKind] = useState("all");
  const [scope, setScope] = useState("project");
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [extensions, setExtensions] = useState<Extension[]>(installed);
  const [adding, setAdding] = useState(false);
  const [detail, setDetail] = useState<Extension | null>(null);
  const [trustCandidate, setTrustCandidate] = useState<Extension | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const label = (item: Extension) => en ? item.name : item.zh;
  const description = (item: Extension) => en ? item.description : item.descriptionZh;
  const filtered = extensions.filter((item) => (kind === "all" || item.kind === kind) && (label(item) + description(item)).toLowerCase().includes(query.toLowerCase()));
  const available = market.filter((item) => (category === "all" || item.category === category) && (label(item) + description(item)).toLowerCase().includes(query.toLowerCase()));
  const counts = { all: extensions.length, plugin: extensions.filter((item) => item.kind === "plugin").length, mcp: extensions.filter((item) => item.kind === "mcp").length, skill: extensions.filter((item) => item.kind === "skill").length };
  const toggle = (id: string, enabled: boolean) => { const item = extensions.find((candidate) => candidate.id === id); if (enabled && item) setTrustCandidate(item); else setExtensions((items) => items.map((candidate) => candidate.id === id ? { ...candidate, enabled } : candidate)); };
  const add = (item: Extension) => setTrustCandidate(item);
  const confirmTrust = () => { if (!trustCandidate) return; const item = trustCandidate; setExtensions((items) => items.some((candidate) => candidate.id === item.id) ? items.map((candidate) => candidate.id === item.id ? { ...candidate, enabled: true } : candidate) : [...items, { ...item, enabled: true }]); setTrustCandidate(null); };
  if (view === "detail") return <PluginDetailSample locale={locale} />;
  if (detail) return <PluginDetailSample locale={locale} item={{ id: detail.id, name: label(detail), description: description(detail), kind: detail.kind, enabled: detail.enabled }} onBack={() => setDetail(null)} />;
  return <div className="sample-surface">
    <div className="sample-plugin-nav"><Tabs variant="quiet" value={page} onValueChange={(next) => { setPage(next); setQuery(""); }}><TabsList aria-label={t("插件页面", "Plugin pages")}><TabsTrigger value="discover">{t("发现", "Discover")}</TabsTrigger><TabsTrigger value="installed">{t("已安装", "Installed")}</TabsTrigger><TabsTrigger value="updates">{t("更新", "Updates")}</TabsTrigger></TabsList></Tabs></div>
    <SettingsPage title={page === "discover" ? t("插件市场", "Plugin marketplace") : page === "updates" ? t("插件更新", "Plugin updates") : t("插件", "Plugins")} description={page === "discover" ? t("按需添加能力，让工作台保持轻巧。", "Add capabilities while keeping your workspace light.") : page === "updates" ? t("查看可用的新版本。", "Review available versions.") : t("管理插件、技能和 MCP。", "Manage plugins, skills, and MCP servers.")} actions={page === "discover" ? <Button variant="outline" onClick={() => {}}><RefreshCw size={14} />{t("刷新目录", "Refresh catalog")}</Button> : page === "installed" ? <Button variant="primary" onClick={() => setAdding(true)}><Download size={14} />{t("添加", "Add")}</Button> : undefined}>
      {page === "installed" ? <>
        <div className="sample-manager-toolbar"><Tabs variant="quiet" value={kind} onValueChange={setKind}><TabsList aria-label={t("扩展类型", "Extension type")}><TabsTrigger value="all" count={counts.all}>{t("全部", "All")}</TabsTrigger><TabsTrigger value="plugin" count={counts.plugin}>{t("插件包", "Plugins")}</TabsTrigger><TabsTrigger value="mcp" count={counts.mcp}>MCP</TabsTrigger><TabsTrigger value="skill" count={counts.skill}>{t("技能", "Skills")}</TabsTrigger></TabsList></Tabs><div className="sample-manager-search"><Input label={t("搜索扩展", "Search extensions")} hideLabel leftIcon={<Search size={15} />} placeholder={t("搜索扩展", "Search extensions")} value={query} onChange={setQuery} /></div></div>
        <div className="sample-manager-scope"><Select label={t("作用范围", "Scope")} width="compact" value={scope} onValueChange={setScope} options={[{ value: "project", label: t("当前项目", "Current project") }, { value: "global", label: t("全局", "Global") }]} /><span>{t("项目覆盖优先；MCP 当前为全局配置", "Project overrides take priority; MCP is global.")}</span></div>
        <ManageList>{filtered.map((item) => <ManageItem key={item.id} variant="row" density="compact" metadata={item.kind === "skill" ? t("技能", "Skill") : item.kind === "mcp" ? "MCP" : t("插件", "Plugin")} status={item.enabled ? t("已启用", "Enabled") : t("已停用", "Disabled")} icon={<item.icon size={18} />} title={label(item)} description={description(item)} enabled={item.enabled} onEnabledChange={(value) => toggle(item.id, value)} onOpen={() => setDetail(item)} />)}{filtered.length === 0 && <DialogNotice>{t("没有匹配的扩展。", "No matching extensions.")}</DialogNotice>}</ManageList>
      </> : page === "discover" ? <>
        <CollectionToolbar search={<Input label={t("搜索插件", "Search plugins")} hideLabel leftIcon={<Search size={15} />} placeholder={t("搜索插件名称或功能", "Search plugins or features")} value={query} onChange={setQuery} />} filters={<div role="group" aria-label={t("分类", "Category")} style={{display:"flex", flexWrap:"wrap", gap:8}}>{[{value:"all",label:t("全部", "All")},{value:"web",label:t("网络", "Web")},{value:"development",label:t("开发", "Development")},{value:"files",label:t("文件", "Files")},{value:"appearance",label:t("外观", "Appearance")}].map((item)=><Button key={item.value} variant={category === item.value ? "primary" : "quiet"} aria-pressed={category===item.value} onClick={()=>setCategory(item.value)}>{item.label}</Button>)}</div>} />
        <div className="sample-market-count">{t(`${available.length} 个插件`, `${available.length} plugins`)}</div>
        <CardGrid columns={2}>{available.map((item) => <CatalogCard key={item.id} title={label(item)} description={description(item)} icon={<item.icon size={22} />} metadata={item.category} onOpen={() => setDetail(item)} action={extensions.some((candidate) => candidate.id === item.id) ? <Button variant="quiet" onClick={() => setDetail(item)}>{t("管理", "Manage")}</Button> : <Button variant="primary" onClick={() => add(item)}><Download size={14} />{t("安装", "Install")}</Button>} />)}</CardGrid>
      </> : <DialogNotice>{t("当前没有可用更新。", "All installed extensions are up to date.")}</DialogNotice>}
    </SettingsPage>
    <Dialog open={adding} onOpenChange={setAdding} title={t("添加 MCP 服务", "Add MCP server")} description={t("填写本地服务的名称与地址。", "Enter the local server name and address.")} footer={<><Button variant="quiet" onClick={() => setAdding(false)}>{t("取消", "Cancel")}</Button><Button variant="primary" onClick={() => { if (name.trim() && url.trim()) { setExtensions((items) => [...items, { id: String(Date.now()), name, zh: name, description: url, descriptionZh: url, kind: "mcp", category: "tools", enabled: true, icon: Plug }]); setName(""); setUrl(""); setAdding(false); } }}>{t("添加", "Add")}</Button></>}><Form><FormItem label={t("名称", "Name")}><Input label={t("名称", "Name")} hideLabel value={name} onChange={setName} /></FormItem><FormItem label={t("服务地址", "Server URL")}><Input label={t("服务地址", "Server URL")} hideLabel value={url} onChange={setUrl} /></FormItem></Form></Dialog>
    {trustCandidate && <PluginTrustSample locale={locale} plugin={trustCandidate.id === "lukas-room" ? roomPlugin : { name: label(trustCandidate), description: description(trustCandidate), author: "Modera", version: "0.1.0", extensions: [], permissions: [] }} onOpenChange={(open) => { if (!open) setTrustCandidate(null); }} onConfirm={confirmTrust} />}
  </div>;
}
