import { BookOpen, Camera, Coffee, Headphones } from "@anypal/ui/icons";
import { useState } from "react";
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxGroup, ComboboxInput, ComboboxItem, ComboboxLabel, ComboboxList, ComboboxSeparator, ComboboxTrigger, useUi } from "@anypal/ui";

function Activity({ icon: Icon, tone, name, detail }: { icon: typeof BookOpen; tone: string; name: string; detail: string }) {
  return <span className="demo-workspace"><span className={`demo-workspace-icon ${tone}`}><Icon size={14} /></span><span><strong>{name}</strong><small>{detail}</small></span></span>;
}

export function ComboboxPreview() {
  const en = useUi().locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  const [value, setValue] = useState("reading");
  return <div className="demo-choice-preview">
    <Combobox label={t("休息活动", "Break activity")} value={value} onValueChange={setValue}>
      <ComboboxTrigger><ComboboxInput aria-label={t("搜索活动", "Search activities")} placeholder={t("搜索活动…", "Search activities…")} /></ComboboxTrigger>
      <ComboboxContent><ComboboxList ariaLabel={t("活动", "Activities")}>
        <ComboboxEmpty>{t("没有匹配的活动。", "No matching activities.")}</ComboboxEmpty>
        <ComboboxGroup><ComboboxLabel>{t("安静时刻", "Quiet moments")}</ComboboxLabel>
          <ComboboxItem value="reading" textValue={t("阅读", "Reading")} keywords={["books"]}><Activity icon={BookOpen} tone="amber" name={t("阅读", "Reading")} detail={t("带上一本喜欢的书", "Bring a favorite book")} /></ComboboxItem>
          <ComboboxItem value="music" textValue={t("听音乐", "Listen to music")}><Activity icon={Headphones} tone="sky" name={t("听音乐", "Listen to music")} detail={t("放松十五分钟", "Unwind for fifteen minutes")} /></ComboboxItem>
        </ComboboxGroup>
        <ComboboxSeparator />
        <ComboboxGroup><ComboboxLabel>{t("出门走走", "Step outside")}</ComboboxLabel>
          <ComboboxItem value="coffee" textValue={t("喝杯咖啡", "Coffee break")}><Activity icon={Coffee} tone="mint" name={t("喝杯咖啡", "Coffee break")} detail={t("换个地方坐坐", "Find a new spot")} /></ComboboxItem>
          <ComboboxItem value="photo" textValue={t("街头摄影", "Photo walk")}><Activity icon={Camera} tone="rose" name={t("街头摄影", "Photo walk")} detail={t("记录沿途的景色", "Capture what you find")} /></ComboboxItem>
        </ComboboxGroup>
      </ComboboxList></ComboboxContent>
    </Combobox>
  </div>;
}
export default ComboboxPreview;
