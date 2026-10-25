import { Bot } from "@anypal/ui/icons";
import { ChatEmptyState, useUi } from "@anypal/ui";
export default function ChatEmptyStatePreview() { const en = useUi().locale === "en"; return <div className="sample-chat-empty-preview"><ChatEmptyState icon={<Bot size={22} />} title={en ? "What shall we do?" : "我们要做些什么?"} description={en ? "Describe what you want to accomplish." : "告诉我你想完成什么。"} /></div>; }
