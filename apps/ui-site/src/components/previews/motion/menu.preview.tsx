import { Archive, Pencil, Pin, Trash2 } from "@yomni/ui/icons";
import { Menu } from "@yomni/ui";

export default function MenuPreview() {
  return <div style={{ maxWidth: 340 }}><Menu label="对话操作" items={[{ label: "重命名", icon: Pencil }, { label: "置顶", icon: Pin }, { label: "归档", icon: Archive, separatorBefore: true }, { label: "删除", icon: Trash2, danger: true }]}><div style={{ padding: "12px 14px", border: "1px solid var(--yomni-line)", borderRadius: 9, width: "100%" }}>今日新闻 · 悬停或右键</div></Menu></div>;
}
