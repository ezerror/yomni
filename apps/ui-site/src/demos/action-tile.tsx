import { Bookmark, Clock3 } from "@anypal/ui/icons";
import { ActionTile, useUi } from "@anypal/ui";

export default function ActionTilePreview() {
  const en = useUi().locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  return <div className="demo-gallery demo-fields"><ActionTile icon={<Bookmark size={18} />} title={t("收藏地点", "Saved places")} description={t("整理准备参观的地点", "Organize places to visit")} onClick={() => {}} /><ActionTile icon={<Clock3 size={18} />} title={t("近期行程", "Recent trips")} description={t("暂时不可用", "Temporarily unavailable")} disabled /></div>;
}
