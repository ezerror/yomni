import { useState } from "react";
import { Check, Copy, Eye, EyeOff, Pencil, Plug, Plus, RefreshCw, Search, SlidersHorizontal, Terminal, Trash2 } from "@yomni/ui/icons";
import { Button, Dialog, DialogInset, DialogNotice, DialogSection, Input, ManageItem, ModelCard, ModelCardSection, RequestHeadersEditor, Select, Tabs, TabsList, TabsTrigger, isImeComposing, type Locale } from "@yomni/ui";
import { ReasoningEffortControl, type ReasoningEffort } from "@yomni/ui/agent";
import { Form, FormItem, SettingsPage, SettingsPanel } from "@yomni/ui/settings";

type Service = { id: string; name: string; endpoint: string; protocol: string; models: number; enabled: boolean };
type Model = { id: string; alias: string; enabled: boolean; context: string; output: string; budget: string; efforts: ReasoningEffort[] };
const initial: Service[] = [
  { id: "deepseek", name: "DeepSeek", endpoint: "https://api.deepseek.com", protocol: "OpenAI Chat Completions", models: 2, enabled: true },
  { id: "north", name: "North", endpoint: "https://api.north.example", protocol: "Anthropic Messages", models: 3, enabled: false },
];
const defaults: Model[] = ["deepseek-flash", "deepseek-v4-pro"].map((id) => ({ id, alias: "", enabled: true, context: "1000000", output: "384000", budget: "48000", efforts: ["minimal", "low", "medium"] }));

function ServiceEditor({ locale, inline = false, onClose, onSave, service }: { locale: Locale; inline?: boolean; onClose: () => void; onSave: (value: Service) => void; service?: Service }) {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const [provider, setProvider] = useState("deepseek");
  const [name, setName] = useState(service?.name ?? "DeepSeek");
  const [endpoint, setEndpoint] = useState(service?.endpoint ?? "https://api.deepseek.com");
  const [protocol, setProtocol] = useState(service?.protocol ?? "OpenAI Chat Completions");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [headers, setHeaders] = useState(false);
  const [headerValues, setHeaderValues] = useState<Record<string, string>>({});
  const [contextBudget, setContextBudget] = useState("48000");
  const [models, setModels] = useState(defaults);
  const [expanded, setExpanded] = useState("deepseek-flash");
  const [query, setQuery] = useState("");
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newId, setNewId] = useState("");
  const [notice, setNotice] = useState("");
  const [fetching, setFetching] = useState(false);
  const enabledCount = models.filter((model) => model.enabled).length;
  const updateModel = (id: string, patch: Partial<Model>) => setModels((current) => current.map((model) => model.id === id ? { ...model, ...patch } : model));
  const addModel = () => { const id = newId.trim(); if (!id || models.some((model) => model.id === id)) return; setModels((current) => [...current, { id, alias: "", enabled: true, context: "", output: "", budget: contextBudget, efforts: ["minimal", "low", "medium"] }]); setExpanded(id); setNewId(""); setAdding(false); };
  return <Dialog open onOpenChange={(value) => { if (!value) onClose(); }} presentation={inline ? "inline" : "modal"} size="wide" className="sample-model-dialog" icon={<Plug size={21} />} title={t("编辑 AI 服务", "Edit AI service")} description={t("连接服务，选择你要使用的模型。", "Connect a service and choose the models to use.")} footerStart={<span className="sample-model-footer-count"><Check size={16} />{t(`已启用 ${enabledCount} 个模型`, `${enabledCount} models enabled`)}</span>} footer={<><Button variant="quiet" onClick={onClose}>{t("取消", "Cancel")}</Button><Button variant="primary" onClick={() => onSave({ id: service?.id ?? "new", name, endpoint, protocol, models: enabledCount, enabled: true })}>{t("保存服务", "Save service")}</Button></>}>
    <DialogSection title={t("服务连接", "Service connection")} actions={<Button variant="quiet" size="small" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}><SlidersHorizontal size={15} />{t("高级设置", "Advanced settings")}</Button>}>
      <Form columns={2}>
        <FormItem label={t("服务", "Service")} labelTone="muted"><Select label={t("服务", "Service")} value={provider} onValueChange={(value) => { setProvider(value); if (value === "deepseek") { setName("DeepSeek"); setEndpoint("https://api.deepseek.com"); } }} options={[{ value: "deepseek", label: "DeepSeek", icon: <span>◈</span> }, { value: "openai", label: "OpenAI", icon: <span>✦</span> }, { value: "custom", label: t("自定义", "Custom"), icon: <Plug size={14} /> }]} /><span className="sample-model-endpoint">{endpoint}</span></FormItem>
        <FormItem label={t("API 密钥", "API key")} labelTone="muted"><Input label={t("API 密钥", "API key")} hideLabel type={showKey ? "text" : "password"} autoComplete="off" placeholder={t("留空表示保留已保存的密钥", "Leave blank to keep the saved key")} value={apiKey} onChange={setApiKey} rightIcon={<button type="button" className="sample-model-eye" aria-label={showKey ? t("隐藏密钥", "Hide key") : t("显示密钥", "Show key")} onClick={() => setShowKey(!showKey)}>{showKey ? <EyeOff size={16} /> : <Eye size={16} />}</button>} /></FormItem>
      </Form>
      {advanced && <DialogInset><Form columns={2}>
        <FormItem label={t("配置名称", "Profile name")} labelTone="muted"><Input label={t("配置名称", "Profile name")} hideLabel value={name} onChange={setName} /></FormItem>
        <FormItem label={t("API 地址", "API URL")} labelTone="muted"><Input label={t("API 地址", "API URL")} hideLabel value={endpoint} onChange={setEndpoint} /></FormItem>
        <FormItem label={t("接口协议", "Protocol")} labelTone="muted"><Select label={t("接口协议", "Protocol")} value={protocol} onValueChange={setProtocol} options={[{ value: "OpenAI Chat Completions", label: "OpenAI Chat Completions" }, { value: "Anthropic Messages", label: "Anthropic Messages" }]} /></FormItem>
        <FormItem label={t("上下文估算预算", "Context input budget")} labelTone="muted"><Input label={t("上下文估算预算", "Context input budget")} hideLabel type="number" min={16000} step={1000} value={contextBudget} onChange={setContextBudget} /></FormItem>
        <div className="sample-model-headers"><Button variant="quiet" size="small" onClick={() => setHeaders(!headers)} aria-expanded={headers}>{headers ? "▾" : "▸"} {t("自定义请求头（非密钥）", "Custom request headers (non-secret)")}</Button>{headers && <RequestHeadersEditor value={headerValues} onChange={setHeaderValues} />}</div>
      </Form></DialogInset>}
    </DialogSection>
    <section className="sample-model-section">
      <div className="sample-model-heading"><div><h3>{t("可用模型", "Available models")}</h3><p>{t("启用后即可在对话中选择，模型参数按需展开。", "Enable models for conversations and expand their settings when needed.")}</p></div><div className="sample-model-heading-actions"><Button variant="quiet" size="small" onClick={() => setAdding(!adding)}><Plus size={15} />{t("添加模型", "Add model")}</Button><Button variant="quiet" size="small" loading={fetching} onClick={() => { setFetching(true); setNotice(""); window.setTimeout(() => { setFetching(false); setNotice(t("模型列表已刷新", "Model list refreshed")); }, 900); }}><RefreshCw size={15} />{t("获取列表", "Fetch list")}</Button></div></div>
      <div className="sample-model-toolbar"><Input label={t("搜索模型名称或 ID", "Search model name or ID")} hideLabel leftIcon={<Search size={16} />} placeholder={t("搜索模型名称或 ID", "Search model name or ID")} value={query} onChange={setQuery} /><button type="button" className="sample-model-filter" aria-pressed={enabledOnly} onClick={() => setEnabledOnly(!enabledOnly)}>{t("已启用模型", "Enabled models")} <span>{enabledCount}</span></button></div>
      {adding && <div className="sample-model-add"><Input label={t("自定义模型 ID", "Custom model ID")} value={newId} onChange={setNewId} placeholder="my-model-id" onKeyDown={(event) => { if (event.key === "Enter" && !isImeComposing(event.nativeEvent)) addModel(); }} /><Button variant="primary" size="small" onClick={addModel}>{t("添加模型", "Add model")}</Button></div>}
      {notice && <DialogNotice>{notice}</DialogNotice>}
      <div className="sample-model-list">{models.filter((model) => (!enabledOnly || model.enabled) && `${model.id} ${model.alias}`.toLowerCase().includes(query.toLowerCase())).map((model) => <ModelCard key={model.id} id={model.id} title={model.alias || model.id} subtitle={model.alias ? model.id : undefined} icon={<Plug size={19} />} expanded={expanded === model.id} onExpandedChange={(value) => setExpanded(value ? model.id : "")} enabled={model.enabled} onEnabledChange={(value) => updateModel(model.id, { enabled: value })} onReset={() => updateModel(model.id, { alias: "", context: "1000000", output: "384000", budget: contextBudget, efforts: ["minimal", "low", "medium"] })} onTest={() => setNotice(t(`${model.id} 连接测试完成`, `${model.id} connection test complete`))} onRemove={() => setModels((current) => current.filter((item) => item.id !== model.id))} labels={{ reset: t("重置配置", "Reset settings"), test: t("测试连接", "Test connection"), remove: t("删除模型", "Remove model"), enabled: t("启用模型", "Enable model") }}>
        <ModelCardSection title={t("基础设置", "Basic settings")}><Input label={t("显示别名（不改变请求中的模型 ID）", "Display alias (does not change the model ID)")} value={model.alias} onChange={(value) => updateModel(model.id, { alias: value })} /><ModelCardSection title={t("可用思考等级", "Available reasoning levels")}><ReasoningEffortControl levels={model.efforts} onChange={(efforts) => updateModel(model.id, { efforts })} /></ModelCardSection></ModelCardSection>
        <ModelCardSection title={t("按模型调整预算", "Per-model budgets")}><Form columns={2}><Input label={t("模型总上下文窗口（token）", "Total context window (tokens)")} type="number" min={16000} max={2000000} suggestions={[32000,64000,128000,200000,256000,500000,1000000,2000000].map((value) => ({ value, label: `${value.toLocaleString()} tokens` }))} value={model.context} onChange={(value) => updateModel(model.id, { context: value })} /><Input label={t("最大输出 token", "Maximum output tokens")} type="number" min={1} max={2000000} suggestions={[4096,8192,16384,32768,65536,128000,131072,262144,384000].map((value) => ({ value, label: `${value.toLocaleString()} tokens` }))} value={model.output} onChange={(value) => updateModel(model.id, { output: value })} /></Form><ModelCardSection title={t("输入预算（高级）", "Input budget (advanced)")}><Input label={t("上下文估算预算", "Context input budget")} type="number" value={model.budget} onChange={(value) => updateModel(model.id, { budget: value })} /></ModelCardSection></ModelCardSection>
      </ModelCard>)}{models.length === 0 && <div className="sample-model-empty">{t("尚无模型，请添加模型。", "No models yet. Add one to get started.")}</div>}</div>
    </section>
  </Dialog>;
}

export default function ModelSample({ locale, view = "all" }: { locale: Locale; view?: "all" | "list" | "editor" }) {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const [page, setPage] = useState("models");
  const [services, setServices] = useState(initial);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [agentEnabled, setAgentEnabled] = useState(true);
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentName, setAgentName] = useState("Local CLI");
  const selected = services.find((item) => item.id === editing);
  const save = (value: Service) => { setServices((current) => current.some((item) => item.id === value.id) ? current.map((item) => item.id === value.id ? value : item) : [...current, { ...value, id: String(Date.now()) }]); setEditing(null); };
  const filtered = services.filter((item) => (item.name + item.endpoint).toLowerCase().includes(query.toLowerCase()));
  if (view === "editor") return <div className="sample-surface sample-model-editor-surface"><ServiceEditor locale={locale} inline onClose={() => {}} onSave={() => {}} service={initial[0]} /></div>;
  return <div className="sample-surface"><div className="sample-plugin-nav"><Tabs variant="quiet" value={page} onValueChange={setPage}><TabsList aria-label={t("模型页面", "Model pages")}><TabsTrigger value="models">{t("模型", "Models")}</TabsTrigger><TabsTrigger value="cli">{t("本地 CLI", "Local CLI")}</TabsTrigger><TabsTrigger value="accounts">{t("厂商账户", "Provider accounts")}</TabsTrigger></TabsList></Tabs></div><SettingsPage title={page === "models" ? t("模型", "Models") : page === "cli" ? t("本地 CLI", "Local CLI") : t("厂商账户", "Provider accounts")} description={page === "models" ? t("管理 AI 服务和启用的模型，对话中记住你的选择。", "Manage AI services and enabled models for conversations.") : page === "cli" ? t("管理本机命令行智能体与可用模型。", "Manage local CLI agents and their available models.") : t("连接模型厂商账户。", "Connect model provider accounts.")} actions={page === "models" ? <Button variant="primary" onClick={() => setEditing("new")}><Plus size={15} />{t("添加 AI 服务", "Add AI service")}</Button> : undefined}>
    {page === "models" && <>
    <div className="sample-manager-toolbar"><div className="sample-manager-search"><Input label={t("搜索服务或模型", "Search services or models")} hideLabel leftIcon={<Search size={15} />} placeholder={t("搜索服务或模型", "Search services or models")} value={query} onChange={setQuery} /></div><span>{t(`共 ${services.length} 个服务，已启用 ${services.filter((item) => item.enabled).length} 个`, `${services.length} services, ${services.filter((item) => item.enabled).length} enabled`)}</span></div>
    <div className="sample-manager-list">{filtered.map((item) => <ManageItem key={item.id} icon={<Plug size={19} />} title={item.name} description={`${item.protocol} · ${item.models} ${t("个模型", "models")}`} enabled={item.enabled} onEnabledChange={(value) => setServices((items) => items.map((service) => service.id === item.id ? { ...service, enabled: value } : service))} actions={<><Button size="small" variant="quiet" aria-label={t("编辑", "Edit")} onClick={() => setEditing(item.id)}><Pencil size={14} /></Button><Button size="small" variant="quiet" aria-label={t("复制", "Duplicate")} onClick={() => setServices((items) => [...items, { ...item, id: String(Date.now()), name: `${item.name} 2` }])}><Copy size={14} /></Button><Button size="small" variant="quiet" aria-label={t("删除", "Delete")} onClick={() => setServices((items) => items.filter((service) => service.id !== item.id))}><Trash2 size={14} /></Button></>} />)}{filtered.length === 0 && <DialogNotice>{t("没有匹配的 AI 服务。", "No matching AI services.")}</DialogNotice>}</div>
    {view === "all" && <div className="sample-manager-section"><ServiceEditor locale={locale} inline onClose={() => {}} onSave={(value) => setServices((current) => current.map((item) => item.id === "deepseek" ? { ...value, id: "deepseek" } : item))} service={initial[0]} /></div>}
    </>}
    {page === "cli" && <SettingsPanel title={t("智能体连接", "Agent connections")} description={t("管理本机命令行智能体与可用模型。", "Manage local CLI agents and their available models.")}><ManageItem icon={<Terminal size={19} />} title={agentName} description={t("CLI 授权 · 2 个模型", "CLI authentication · 2 models")} enabled={agentEnabled} onEnabledChange={setAgentEnabled} actions={<Button size="small" variant="quiet" onClick={() => setAgentOpen(true)}><Pencil size={14} />{t("编辑", "Edit")}</Button>} /></SettingsPanel>}
    {page === "accounts" && <DialogNotice>{t("厂商账户页面将在接入账户数据后展示。", "Provider accounts will appear here when account data is connected.")}</DialogNotice>}
    {editing !== null && <ServiceEditor key={editing} locale={locale} onClose={() => setEditing(null)} onSave={save} service={selected} />}
    <Dialog open={agentOpen} onOpenChange={setAgentOpen} title={t("编辑智能体连接", "Edit agent connection")} footer={<Button variant="primary" onClick={() => setAgentOpen(false)}>{t("保存", "Save")}</Button>}><Form><FormItem label={t("名称", "Name")}><Input label={t("名称", "Name")} hideLabel value={agentName} onChange={setAgentName} /></FormItem></Form></Dialog>
  </SettingsPage></div>;
}
