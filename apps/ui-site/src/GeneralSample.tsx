import { useState } from "react";
import { Bell, Keyboard, Languages, ShieldCheck } from "@anypal/ui/icons";
import { ActionTile, Select, Tabs, TabsList, TabsTrigger, ToggleRow, type Locale } from "@anypal/ui";
import { Form, FormItem, SettingsColumns, SettingsPage, SettingsPanel } from "@anypal/ui/settings";

export default function GeneralSample({ locale }: { locale: Locale }) {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const [language, setLanguage] = useState(locale);
  const [approval, setApproval] = useState("ask");
  const [notifications, setNotifications] = useState(true);
  const [sounds, setSounds] = useState(false);
  return <div className="sample-surface"><SettingsPage title={t("通用设置", "General settings")} description={t("调整语言、操作确认和通知偏好。", "Choose your language, approvals, and notifications.")}>
    <SettingsColumns columns={2}>
      <SettingsPanel title={t("界面与语言", "Interface and language")} description={t("适用于所有工作区。", "Applies to every workspace.")}><Form><FormItem variant="inline" label={t("显示语言", "Display language")} description={t("菜单、按钮和提示信息使用的语言", "Language used by menus, controls, and messages.")}><Select label={t("显示语言", "Display language")} width="compact" value={language} onValueChange={(value) => setLanguage(value as Locale)} options={[{ value: "zh-CN", label: "简体中文" }, { value: "en", label: "English" }]} /></FormItem><ActionTile icon={<Languages size={17} />} title={t("语言预览", "Language preview")} description={language === "en" ? "English" : "简体中文"} /></Form></SettingsPanel>
      <SettingsPanel title={t("操作确认", "Action approvals")} description={t("决定何时询问你的许可。", "Choose when actions require approval.")}><Form><FormItem label={t("默认确认方式", "Default approval mode")} description={t("仅用于预览，不会更改应用设置。", "Preview only; app settings are unchanged.")}><Tabs variant="segment" value={approval} onValueChange={setApproval}><TabsList aria-label={t("默认确认方式", "Default approval mode")}><TabsTrigger value="ask">{t("每次询问", "Always ask")}</TabsTrigger><TabsTrigger value="smart">{t("智能判断", "Smart")}</TabsTrigger></TabsList></Tabs></FormItem><ActionTile icon={<ShieldCheck size={17} />} title={t("查看许可说明", "View approval details")} description={t("了解不同操作的确认方式", "Learn how different actions are approved.")} /></Form></SettingsPanel>
      <SettingsPanel title={t("通知", "Notifications")} description={t("控制任务完成时的提醒方式。", "Control task completion alerts.")}><Form><ToggleRow label={t("桌面通知", "Desktop notifications")} description={t("任务完成或需要操作时提醒", "Notify when a task finishes or needs input.")} checked={notifications} onCheckedChange={setNotifications} /><ToggleRow label={t("提示音", "Sounds")} description={t("通知同时播放提示音", "Play a sound with notifications.")} checked={sounds} onCheckedChange={setSounds} disabled={!notifications} /></Form></SettingsPanel>
      <SettingsPanel title={t("快捷操作", "Quick actions")} description={t("常用操作入口。", "Shortcuts for common actions.")}><ActionTile icon={<Keyboard size={17} />} title={t("键盘快捷键", "Keyboard shortcuts")} description={t("查看可用的快捷键", "Browse available shortcuts.")} /><ActionTile icon={<Bell size={17} />} title={t("通知记录", "Notification history")} description={t("查看最近的提醒", "Review recent alerts.")} /></SettingsPanel>
    </SettingsColumns>
  </SettingsPage></div>;
}
