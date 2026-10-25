import { MessageScroller, useUi } from "@anypal/ui";

export default function MessageScrollerPreview() {
  const { locale } = useUi();
  const zh = locale !== "en";
  return <MessageScroller navigation="rail" style={{ height: 420 }}>
    {Array.from({ length: 12 }, (_, index) => <article key={index} data-message-id={`preview-${index}`} data-from={index % 2 ? "assistant" : "user"} style={{ padding: "20px 44px 20px 20px", minHeight: 100 }}>
      <strong>{index % 2 ? (zh ? "助手" : "Assistant") : (zh ? "用户" : "User")}</strong>
      <p className="message-content">{zh ? `第 ${index + 1} 条消息：使用右侧刻度预览和定位对话，向上滚动可以停留在历史内容。` : `Message ${index + 1}: Preview and navigate using the rail. Scroll up to keep your reading position.`}</p>
    </article>)}
  </MessageScroller>;
}
