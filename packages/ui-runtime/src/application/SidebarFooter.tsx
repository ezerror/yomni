import { useApplicationContributions } from "../ApplicationContribution";
import { ChatSidebarFooter } from "@yomni/ui/chat";
import { PluginSidebarFooterMount } from "../features/plugin-ui/PluginUiPositionSlots";

/** One ordered outlet for every footer contributor, including built-in plugins. */
export function SidebarFooter({
  projectId,
  sessionId,
  expanded = true,
  onSettings,
  openConversation,
}: {
  projectId?: string | undefined;
  sessionId?: string | undefined;
  expanded?: boolean;
  onSettings: (section: string) => void;
  openConversation: (id: string, messageId?: string) => Promise<boolean>;
}) {
  const state = useApplicationContributions({
    slot: "yomni.app-conversations.sidebar-footer",
    context: {
      ...(projectId ? { projectId } : {}),
      ...(sessionId ? { sessionId } : {}),
    },
  });
  const items = [...state.items].sort(
    (a, b) =>
      (Number(a.content.order) || 0) - (Number(b.content.order) || 0) ||
      a.id.localeCompare(b.id),
  );
  return (
    <ChatSidebarFooter orientation={expanded ? "horizontal" : "vertical"}>
      {items.map((item) => (
        <div
          key={item.handle}
          className="yomni-chat-sidebar-footer-item"
          style={
            expanded && Number(item.content.grow) > 0
              ? {
                  flexGrow: Number(item.content.grow),
                  flexBasis: 0,
                  minWidth: 40,
                }
              : undefined
          }
        >
          {state.render([item], { projectId, sessionId, expanded, onSettings })}
        </div>
      ))}
      <PluginSidebarFooterMount
        projectId={projectId ?? ""}
        sessionId={sessionId ?? ""}
        openConversation={openConversation}
      />
    </ChatSidebarFooter>
  );
}
