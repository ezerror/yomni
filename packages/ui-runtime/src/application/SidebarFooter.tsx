import { useApplicationContributions } from "../ApplicationContribution";
import { ChatSidebarFooter, ChatSidebarFooterExtensions } from "@yomni/ui/chat";
import {
  PluginUiProvider,
  slotRenderer,
} from "../features/plugin-ui/PluginUiProvider";
import { PluginDocument } from "../features/plugin-ui/PluginDocument";
import type { PluginSlotItem } from "@yomni/contracts";

function footerOrder(item: PluginSlotItem): number {
  if (typeof item.content.order === "number") return item.content.order;
  // Portable footer actions previously followed the account, tasks and update entries.
  return slotRenderer(item) ? Number.MAX_SAFE_INTEGER : 0;
}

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
    (a, b) => footerOrder(a) - footerOrder(b) || a.id.localeCompare(b.id),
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
          {slotRenderer(item) ? (
            <PluginUiProvider
              projectId={projectId ?? ""}
              sessionId={sessionId ?? ""}
              openConversation={openConversation}
            >
              <ChatSidebarFooterExtensions>
                <PluginDocument id={item.id} projectScope />
              </ChatSidebarFooterExtensions>
            </PluginUiProvider>
          ) : (
            state.render([item], { projectId, sessionId, expanded, onSettings })
          )}
        </div>
      ))}
    </ChatSidebarFooter>
  );
}
