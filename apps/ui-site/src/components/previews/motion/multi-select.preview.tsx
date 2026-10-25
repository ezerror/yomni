import { Circle } from "@anypal/ui/icons";
import { MultiSelect, MultiSelectContent, MultiSelectEmpty, MultiSelectGroup, MultiSelectInput, MultiSelectItem, MultiSelectLabel, MultiSelectList, MultiSelectTrigger, MultiSelectValue, useUi } from "@anypal/ui";

export function MultiSelectPreview() {
  const en = useUi().locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  return <div className="demo-choice-preview">
    <MultiSelect label={t("旅行偏好", "Travel interests")} defaultValue={["museum", "food"]}>
      <MultiSelectTrigger><MultiSelectValue placeholder={t("选择偏好", "Choose interests")} /><MultiSelectInput aria-label={t("搜索偏好", "Search interests")} /></MultiSelectTrigger>
      <MultiSelectContent><MultiSelectList ariaLabel={t("旅行偏好", "Travel interests")}>
        <MultiSelectEmpty>{t("没有匹配项。", "No matching interests.")}</MultiSelectEmpty>
        <MultiSelectGroup><MultiSelectLabel>{t("城市", "In the city")}</MultiSelectLabel>
          <MultiSelectItem value="museum" textValue={t("博物馆", "Museums")}><span className="demo-team"><Circle size={11} className="rose" />{t("博物馆", "Museums")}</span></MultiSelectItem>
          <MultiSelectItem value="food" textValue={t("美食", "Local food")}><span className="demo-team"><Circle size={11} className="sky" />{t("美食", "Local food")}</span></MultiSelectItem>
          <MultiSelectItem value="market" textValue={t("市集", "Markets")}><span className="demo-team"><Circle size={11} className="amber" />{t("市集", "Markets")}</span></MultiSelectItem>
        </MultiSelectGroup>
        <MultiSelectGroup><MultiSelectLabel>{t("户外", "Outdoors")}</MultiSelectLabel>
          <MultiSelectItem value="hiking" textValue={t("徒步", "Hiking")}><span className="demo-team"><Circle size={11} className="mint" />{t("徒步", "Hiking")}</span></MultiSelectItem>
          <MultiSelectItem value="kayak" textValue={t("皮划艇", "Kayaking")} disabled><span className="demo-team"><Circle size={11} className="slate" />{t("皮划艇", "Kayaking")}</span></MultiSelectItem>
        </MultiSelectGroup>
      </MultiSelectList></MultiSelectContent>
    </MultiSelect>
  </div>;
}
export default MultiSelectPreview;
