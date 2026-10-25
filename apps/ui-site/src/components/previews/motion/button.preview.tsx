import { ArrowRight, Download, Trash2 } from "@anypal/ui/icons";
import { Button, useUi } from "@anypal/ui";

export function ButtonPreview() {
  const en = useUi().locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  return <div className="demo-gallery">
    <section><h3>{t("外观", "Variants")}</h3><div className="demo-inline">
      <Button variant="primary" size="md">{t("创建行程", "Create trip")} <ArrowRight size={14} /></Button>
      <Button variant="secondary" size="md"><Download size={14} /> {t("下载地图", "Download map")}</Button>
      <Button variant="outline" size="md">{t("查看路线", "View route")}</Button>
      <Button variant="ghost" size="md">{t("稍后", "Later")}</Button>
    </div></section>
    <section><h3>{t("尺寸", "Sizes")}</h3><div className="demo-inline">
      <Button variant="primary" size="sm">{t("小", "Small")}</Button>
      <Button variant="primary" size="md">{t("中", "Medium")}</Button>
      <Button variant="primary" size="lg">{t("大", "Large")}</Button>
      <Button variant="secondary" size="icon" aria-label={t("删除", "Delete")}><Trash2 size={15} /></Button>
    </div></section>
    <section><h3>{t("交互状态", "Interaction")}</h3><div className="demo-inline">
      <Button variant="primary" ripple>{t("涟漪", "Ripple")}</Button>
      <Button variant="outline" ripple>{t("点击我", "Tap me")}</Button>
      <Button loading>{t("加载中", "Loading")}</Button>
      <Button disabled>{t("不可用", "Disabled")}</Button>
    </div></section>
  </div>;
}
export default ButtonPreview;
