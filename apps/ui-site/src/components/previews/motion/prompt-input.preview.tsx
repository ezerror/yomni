import { useState } from "react";
import { ChatToolbarButton, PromptInput, useUi } from "@pal/ui";
export default function PromptInputPreview() { const [value, setValue] = useState(""); const [sent, setSent] = useState(""); const en = useUi().locale === "en"; return <div className="sample-chat-prompt-preview"><PromptInput value={value} onValueChange={setValue} onSubmit={() => { setSent(value); setValue(""); }} placeholder={en ? "Tell the assistant what to do…" : "告诉助手你想完成什么……"} options={<ChatToolbarButton>gpt-5.5</ChatToolbarButton>} />{sent && <p>{en ? "Sent: " : "已发送："}{sent}</p>}</div>; }
