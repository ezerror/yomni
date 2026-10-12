import { LayoutTemplate, PanelRight, ShieldCheck } from "@modera/ui/icons";
import { Button, Dialog, DialogNotice, type Locale } from "@modera/ui";

export interface TrustPlugin { name: string; description: string; author: string; version: string; extensions: readonly ("conversation.stage" | "panel")[]; permissions: readonly string[]; }
export const roomPlugin: TrustPlugin = { name: "卢卡的小屋", description: "在温暖的 3D 洞穴小屋里，陪小狗卢卡一起思考、查资料和完成工作。", author: "Modera", version: "0.2.0", extensions: ["conversation.stage", "panel"], permissions: [] };

export default function PluginTrustSample({ locale, plugin = roomPlugin, inline = false, open = true, onOpenChange = () => {}, onConfirm = () => {} }: { locale: Locale; plugin?: TrustPlugin; inline?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; onConfirm?: () => void }) {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  return <Dialog open={open} onOpenChange={onOpenChange} presentation={inline ? "inline" : "modal"} size="wide" className="sample-plugin-trust" icon={<ShieldCheck size={25} />} title={t(`启用 ${plugin.name}?`, `Enable ${plugin.name}?`)} footer={<><Button variant="default" onClick={() => onOpenChange(false)}>{t("取消", "Cancel")}</Button><Button variant="primary" onClick={onConfirm}>{t("信任并启用", "Trust and enable")}</Button></>}>
    <p className="sample-plugin-trust-meta">{plugin.author} · {plugin.version} · {t("当前项目", "Current project")}</p>
    <p className="sample-plugin-trust-description">{plugin.description}</p>
    <section className="sample-plugin-trust-section"><h3>{t("界面扩展", "UI extensions")}</h3><div className="sample-plugin-points">{plugin.extensions.map((point) => <span key={point}>{point === "panel" ? <PanelRight size={15} /> : <LayoutTemplate size={15} />}{point === "panel" ? t("侧边栏", "Sidebar") : t("对话舞台", "Conversation stage")}</span>)}</div></section>
    <section className="sample-plugin-trust-section"><h3>{t("插件声明的能力", "Declared capabilities")}</h3>{plugin.permissions.length ? <div className="sample-plugin-permissions">{plugin.permissions.map((permission) => <div key={permission}>{permission}</div>)}</div> : <p>{t("未声明额外权限", "No additional permissions declared")}</p>}</section>
    <DialogNotice tone="warning">{t("仅启用你信任的插件。当前插件在应用进程内运行，声明权限不是系统沙箱，插件代码可能访问当前用户可访问的文件、网络与程序。", "Enable only plugins you trust. Plugins run in the app process; declared permissions are not a system sandbox, and plugin code may access files, networks, and programs available to your account.")}</DialogNotice>
  </Dialog>;
}
