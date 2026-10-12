import { Bot, Paperclip, Settings2 } from "@modera/ui/icons";
import { ChatToolbarButton, useUi } from "@modera/ui";
export default function ChatToolbarButtonPreview() { const en = useUi().locale === "en"; return <div className="demo-inline"><ChatToolbarButton aria-label={en ? "Attach file" : "添加附件"}><Paperclip size={16} /></ChatToolbarButton><ChatToolbarButton><Bot size={16} />gpt-5.5</ChatToolbarButton><ChatToolbarButton><Settings2 size={16} />{en ? "Settings" : "设置"}</ChatToolbarButton></div>; }
