import { useState } from "react";
import { Select, useUi } from "@modera/ui";
import { SettingsColumns, SettingsPanel } from "@modera/ui/settings";

export default function SettingsColumnsPreview() {
  const en = useUi().locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  const [columns, setColumns] = useState<1 | 2>(2);
  return <div className="demo-gallery"><div className="demo-select-field"><span>{t("面板栏数", "Panel columns")}</span><Select label={t("面板栏数", "Panel columns")} value={String(columns)} onValueChange={(value) => setColumns(Number(value) as 1 | 2)} options={[{ value: "1", label: t("一栏", "One column") }, { value: "2", label: t("两栏", "Two columns") }]} /></div><SettingsColumns columns={columns}><SettingsPanel title={t("通知", "Notifications")} description={t("管理消息提醒。", "Manage message alerts.")}><span /></SettingsPanel><SettingsPanel title={t("隐私", "Privacy")} description={t("调整数据访问方式。", "Control data access.")}><span /></SettingsPanel></SettingsColumns></div>;
}
