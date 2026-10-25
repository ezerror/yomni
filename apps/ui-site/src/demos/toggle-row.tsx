import { useState } from "react";
import { ToggleRow, useUi } from "@anypal/ui";

export default function ToggleRowPreview() {
  const en = useUi().locale === "en";
  const [proxy, setProxy] = useState(false);
  const [logs, setLogs] = useState(true);
  return <div className="demo-gallery demo-fields">
    <section><h3>{en ? "With description" : "带说明"}</h3><ToggleRow label={en ? "Custom HTTP proxy" : "自定义 HTTP 代理"} description={en ? "Uses the system proxy when disabled" : "关闭时自动继承系统代理"} checked={proxy} onCheckedChange={setProxy} /></section>
    <section><h3>{en ? "Without description" : "无说明"}</h3><ToggleRow label={en ? "Enable logs" : "启用日志"} checked={logs} onCheckedChange={setLogs} /></section>
    <section><h3>{en ? "Disabled" : "禁用"}</h3><ToggleRow label={en ? "Managed setting" : "受管理的设置"} description={en ? "Controlled by your organization" : "由组织统一管理"} checked onCheckedChange={() => {}} disabled /></section>
  </div>;
}
