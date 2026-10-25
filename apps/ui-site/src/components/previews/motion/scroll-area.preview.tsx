import { ScrollArea } from "@anypal/ui";

export default function ScrollAreaPreview() {
  return <ScrollArea style={{ height: 240, maxWidth: 360, padding: 12, border: "1px solid var(--mu-line)", borderRadius: 12 }}>{Array.from({ length: 18 }, (_, index) => <p key={index}>对话记录 {index + 1}</p>)}</ScrollArea>;
}
