import { useState } from "react";
import { Input, Select, Switch, useUi } from "@modera/ui";
import { Form, FormItem, SettingsPanel } from "@modera/ui/settings";

export default function FormPreview() {
  const en = useUi().locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  const [place, setPlace] = useState("studio");
  const [quiet, setQuiet] = useState(true);
  return <div className="demo-gallery">
    <section><h3>{t("一栏 · 上下排列", "One column · stacked")}</h3><SettingsPanel title={t("预约", "Reservation")}><Form>
      <FormItem label={t("地点", "Location")}><Select label={t("地点", "Location")} value={place} onValueChange={setPlace} options={[{ value: "studio", label: t("摄影棚", "Studio") }, { value: "garden", label: t("花园", "Garden") }]} /></FormItem>
      <FormItem label={t("备注", "Note")}><Input label={t("备注", "Note")} hideLabel placeholder={t("补充安排", "Add a note")} /></FormItem>
    </Form></SettingsPanel></section>
    <section><h3>{t("两栏 · 横向设置项", "Two columns · inline item")}</h3><SettingsPanel title={t("偏好", "Preferences")}><Form columns={2}>
      <FormItem label={t("开始时间", "Start time")}><Input label={t("开始时间", "Start time")} hideLabel type="time" defaultValue="09:00" /></FormItem>
      <FormItem label={t("人数", "Guests")}><Input label={t("人数", "Guests")} hideLabel type="number" min={1} max={12} defaultValue={2} /></FormItem>
      <FormItem variant="inline" span="full" label={t("安静模式", "Quiet mode")} description={t("关闭提醒音效。", "Mute notification sounds.")}><Switch label={t("安静模式", "Quiet mode")} checked={quiet} onCheckedChange={setQuiet} /></FormItem>
    </Form></SettingsPanel></section>
  </div>;
}
