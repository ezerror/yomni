import { PanelRight } from "@anypal/ui/icons";
import { ChatTopbar, ChatToolbarButton, useUi } from "@anypal/ui";
export default function ChatTopbarPreview() { const en = useUi().locale === "en"; return <ChatTopbar title={en ? "New conversation" : "新对话"} actions={<ChatToolbarButton aria-label={en ? "Open panel" : "打开面板"}><PanelRight size={16} /></ChatToolbarButton>} />; }
