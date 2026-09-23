import { useState } from "react";
import { Copy, Pencil, Plug, Plus, Search, Terminal, Trash2 } from "lucide-react";
import { Button, Dialog, DialogNotice, DialogSection, Input, ManageItem, Select, Switch, type Locale } from "@modera/ui";
import { Form, FormItem, SettingsPage, SettingsPanel } from "@modera/ui/settings";

type Service = { id: string; name: string; endpoint: string; protocol: string; models: number; enabled: boolean };
const initial: Service[] = [
  { id: "atlas", name: "Atlas", endpoint: "https://api.atlas.example", protocol: "OpenAI Compatible", models: 2, enabled: true },
  { id: "north", name: "North", endpoint: "https://api.north.example", protocol: "Anthropic Messages", models: 3, enabled: false },
];

export default function ModelSample({ locale }: { locale: Locale }) {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const [services, setServices] = useState(initial);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftEndpoint, setDraftEndpoint] = useState("");
  const [draftProtocol, setDraftProtocol] = useState("OpenAI Compatible");
  const [advanced, setAdvanced] = useState(false);
  const [defaultModel, setDefaultModel] = useState(true);
  const [agentEnabled, setAgentEnabled] = useState(true);
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentName, setAgentName] = useState("Local CLI");
  const current = services.find((item) => item.id === editing);
  const open = (item?: Service) => { setEditing(item?.id ?? "new"); setDraftName(item?.name ?? ""); setDraftEndpoint(item?.endpoint ?? ""); setDraftProtocol(item?.protocol ?? "OpenAI Compatible"); };
  const save = () => { if (!draftName.trim()) return; setServices((items) => editing === "new" ? [...items, { id: String(Date.now()), name: draftName, endpoint: draftEndpoint, protocol: draftProtocol, models: 0, enabled: true }] : items.map((item) => item.id === editing ? { ...item, name: draftName, endpoint: draftEndpoint, protocol: draftProtocol } : item)); setEditing(null); };
  const filtered = services.filter((item) => (item.name + item.endpoint).toLowerCase().includes(query.toLowerCase()));
  return <div className="sample-surface"><SettingsPage title={t("模型", "Models")} description={t("管理 AI 服务和启用的模型，对话中记住你的选择。", "Manage AI services and enabled models for conversations.")} actions={<Button variant="primary" onClick={() => open()}><Plus size={15} />{t("添加 AI 服务", "Add AI service")}</Button>}>
    <div className="sample-manager-toolbar"><div className="sample-manager-search"><Input label={t("搜索服务或模型", "Search services or models")} hideLabel leftIcon={<Search size={15} />} placeholder={t("搜索服务或模型", "Search services or models")} value={query} onChange={setQuery} /></div><span>{t(`共 ${services.length} 个服务，已启用 ${services.filter((item) => item.enabled).length} 个`, `${services.length} services, ${services.filter((item) => item.enabled).length} enabled`)}</span></div>
    <div className="sample-manager-list">{filtered.map((item) => <ManageItem key={item.id} icon={<Plug size={19} />} title={item.name} description={`${item.protocol} · ${item.models} ${t("个模型", "models")}`} enabled={item.enabled} onEnabledChange={(value) => setServices((items) => items.map((service) => service.id === item.id ? { ...service, enabled: value } : service))} actions={<><Button size="small" variant="quiet" aria-label={t("编辑", "Edit")} onClick={() => open(item)}><Pencil size={14} /></Button><Button size="small" variant="quiet" aria-label={t("复制", "Duplicate")} onClick={() => setServices((items) => [...items, { ...item, id: String(Date.now()), name: `${item.name} 2` }])}><Copy size={14} /></Button><Button size="small" variant="quiet" aria-label={t("删除", "Delete")} onClick={() => setServices((items) => items.filter((service) => service.id !== item.id))}><Trash2 size={14} /></Button></>} />)}{filtered.length === 0 && <DialogNotice>{t("没有匹配的 AI 服务。", "No matching AI services.")}</DialogNotice>}</div>
    <div className="sample-manager-section"><SettingsPanel title={t("智能体连接", "Agent connections")} description={t("管理本机命令行智能体与可用模型。", "Manage local CLI agents and their available models.")}><ManageItem icon={<Terminal size={19} />} title={agentName} description={t("CLI 授权 · 2 个模型", "CLI authentication · 2 models")} enabled={agentEnabled} onEnabledChange={setAgentEnabled} actions={<Button size="small" variant="quiet" onClick={() => setAgentOpen(true)}><Pencil size={14} />{t("编辑", "Edit")}</Button>} /></SettingsPanel></div>
    <Dialog open={editing !== null} onOpenChange={(value) => { if (!value) setEditing(null); }} size="wide" icon={<Plug size={21} />} title={current ? t("编辑 AI 服务", "Edit AI service") : t("添加 AI 服务", "Add AI service")} description={t("连接服务，选择你要使用的模型。", "Connect a service and choose the models to use.")} footerStart={t("预览数据，不会保存到应用", "Preview data; nothing is saved to the app")} footer={<><Button variant="quiet" onClick={() => setEditing(null)}>{t("取消", "Cancel")}</Button><Button variant="primary" onClick={save}>{t("保存服务", "Save service")}</Button></>}>
      <DialogSection title={t("服务连接", "Service connection")} actions={<Button variant="quiet" onClick={() => setAdvanced(!advanced)}>{t("高级设置", "Advanced")}</Button>}><Form columns={2}><FormItem label={t("配置名称", "Profile name")}><Input label={t("配置名称", "Profile name")} hideLabel value={draftName} onChange={setDraftName} /></FormItem><FormItem label={t("API 地址", "API URL")}><Input label={t("API 地址", "API URL")} hideLabel value={draftEndpoint} onChange={setDraftEndpoint} /></FormItem><FormItem label={t("接口协议", "Protocol")}><Select label={t("接口协议", "Protocol")} value={draftProtocol} onValueChange={setDraftProtocol} options={[{ value: "OpenAI Compatible", label: "OpenAI Compatible" }, { value: "Anthropic Messages", label: "Anthropic Messages" }]} /></FormItem>{advanced && <FormItem label={t("上下文预算", "Context budget")}><Input label={t("上下文预算", "Context budget")} hideLabel type="number" defaultValue={48000} min={1000} step={1000} /></FormItem>}</Form></DialogSection>
      <DialogNotice>{current ? t(`已获取 ${current.models} 个模型`, `${current.models} models available`) : t("保存服务后可以添加模型。", "Save the service to add models.")}</DialogNotice>
      <DialogSection title={t("可用模型", "Available models")} description={t("启用后即可在对话中选择。", "Enable models to use them in conversations.")}><FormItem variant="inline" label={t("默认模型", "Default model")}><Switch label={t("默认模型", "Default model")} checked={defaultModel} onCheckedChange={setDefaultModel} /></FormItem></DialogSection>
    </Dialog>
    <Dialog open={agentOpen} onOpenChange={setAgentOpen} title={t("编辑智能体连接", "Edit agent connection")} footer={<Button variant="primary" onClick={() => setAgentOpen(false)}>{t("保存", "Save")}</Button>}><Form><FormItem label={t("名称", "Name")}><Input label={t("名称", "Name")} hideLabel value={agentName} onChange={setAgentName} /></FormItem></Form></Dialog>
  </SettingsPage></div>;
}
