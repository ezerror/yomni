import { PanelRight } from "@pal/ui/icons";
import { ChatTopbar, ChatToolbarButton, useUi } from "@pal/ui";
export default function ChatTopbarPreview() { const en = useUi().locale === "en"; return <ChatTopbar title={en ? "New conversation" : "新对话"} actions={<ChatToolbarButton aria-label={en ? "Open panel" : "打开面板"}><PanelRight size={16} /></ChatToolbarButton>} />; }
