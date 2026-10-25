import { useState } from "react";
import { Switch, useUi } from "@anypal/ui";

export function SwitchPreview() {
  const en = useUi().locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  const [on, setOn] = useState(true);
  const [off, setOff] = useState(false);
  return <div className="demo-gallery demo-fields">
    <section><h3>{t("可交互", "Interactive")}</h3><div className="demo-switch-states">
      <div><Switch checked={on} onCheckedChange={setOn} label={t("播放提示音", "Play sounds")} showLabel /></div>
      <div><Switch checked={off} onCheckedChange={setOff} label={t("自动播放", "Autoplay")} showLabel /></div>
    </div></section>
    <section><h3>{t("禁用状态", "Disabled states")}</h3><div className="demo-switch-states">
      <div><Switch checked disabled onCheckedChange={() => {}} label={t("开启 · 禁用", "On · disabled")} showLabel /></div>
      <div><Switch checked={false} disabled onCheckedChange={() => {}} label={t("关闭 · 禁用", "Off · disabled")} showLabel /></div>
    </div></section>
  </div>;
}
export default SwitchPreview;
