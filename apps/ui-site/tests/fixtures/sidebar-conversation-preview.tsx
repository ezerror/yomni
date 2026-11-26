import { createRoot } from "react-dom/client";
import { SidebarConversationPreview, SidebarConversationRow, UiProvider } from "@yomni/ui";
import { Pin } from "@yomni/ui/icons";
import "@yomni/ui/styles.css";
import "../../../../plugins/conversation-views/ui/application.css";
import "../../../../plugins/conversation-views/ui/features/conversations/conversations.css";
import "../../../../plugins/conversation-views/ui/app/sidebar.css";

const theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
const title = "整理 Workflow 插件工作台";
createRoot(document.getElementById("root")!).render(
  <UiProvider theme={theme} density="compact" style={{ background: "var(--yomni-page)", minHeight: "100vh" }}>
    <div className="yomni-chat-app" data-variant="workspace" style={{ padding: 16 }}>
      <aside className="app-sidebar yomni-workspace-sidebar" style={{ width: 260 }}>
        <SidebarConversationRow
          className="conversation-row active yomni-sidebar-title-row"
          actionsLabel="会话操作"
          items={[{ label: "置顶" }]}
          quickAction={{ label: "置顶", icon: <Pin size={14} />, onSelect() {} }}
        >
          <SidebarConversationPreview title={title} project="pal" time={{ value: "2026-11-05", label: "3 周前" }}>
            <button type="button" className="conversation">{title}</button>
          </SidebarConversationPreview>
        </SidebarConversationRow>
      </aside>
    </div>
  </UiProvider>,
);
