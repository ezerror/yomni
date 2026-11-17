import { ScrollArea } from "@yomni/ui";

export default function ScrollAreaPreview() {
  return <ScrollArea style={{ height: 240, maxWidth: 360, padding: 12, border: "1px solid var(--yomni-line)", borderRadius: 12 }}>{Array.from({ length: 18 }, (_, index) => <p key={index}>对话记录 {index + 1}</p>)}</ScrollArea>;
}
