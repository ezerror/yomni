import { useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, useUi } from "@modera/ui";

export function SelectPreview() {
  const en = useUi().locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  const [value, setValue] = useState("morning");
  const [delivery, setDelivery] = useState("");
  return <div className="demo-gallery demo-fields">
    <section><h3>{t("受控选择", "Controlled")}</h3>
      <Select value={value} onValueChange={setValue}>
        <SelectTrigger aria-label={t("预约时间", "Appointment time")}><SelectValue placeholder={t("选择时间", "Choose a time")} /></SelectTrigger>
        <SelectContent>
          <SelectItem value="morning">{t("上午 9:00", "9:00 AM")}</SelectItem>
          <SelectItem value="noon">{t("中午 12:00", "12:00 PM")}</SelectItem>
          <SelectItem value="evening">{t("下午 4:00", "4:00 PM")}</SelectItem>
        </SelectContent>
      </Select>
    </section>
    <section><h3>{t("占位与禁用选项", "Placeholder and disabled option")}</h3>
      <Select value={delivery} onValueChange={setDelivery}>
        <SelectTrigger aria-label={t("配送方式", "Delivery method")}><SelectValue placeholder={t("选择配送方式", "Choose delivery method")} /></SelectTrigger>
        <SelectContent>
          <SelectItem value="pickup">{t("到店自取", "Pick up")}</SelectItem>
          <SelectItem value="courier">{t("快递配送", "Courier")}</SelectItem>
          <SelectItem value="drone" disabled>{t("无人机配送（暂不可用）", "Drone delivery (unavailable)")}</SelectItem>
        </SelectContent>
      </Select>
    </section>
    <section><h3>{t("整体禁用", "Disabled")}</h3>
      <Select defaultValue="pickup" disabled>
        <SelectTrigger aria-label={t("固定配送方式", "Fixed delivery method")}><SelectValue placeholder={t("选择配送方式", "Choose delivery method")} /></SelectTrigger>
        <SelectContent><SelectItem value="pickup">{t("到店自取", "Pick up")}</SelectItem></SelectContent>
      </Select>
    </section>
  </div>;
}
export default SelectPreview;
