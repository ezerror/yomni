import { useApplicationContributions } from "../ApplicationContribution";
import {
  ChatSidebarFooter,
  ChatSidebarFooterExtensions,
  OverflowActionBar,
} from "@yomni/ui/chat";
import {
  PluginUiProvider,
  slotRenderer,
} from "../features/plugin-ui/PluginUiProvider";
import { PluginDocument } from "../features/plugin-ui/PluginDocument";
import type { PluginSlotItem } from "@yomni/contracts";
import { useActionBarLabels } from "../action-bar-labels";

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
  const labels = useActionBarLabels();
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
      <OverflowActionBar
        orientation={expanded ? "horizontal" : "vertical"}
        placement={expanded ? "above-end" : "right-end"}
        preferenceKey="yomni.slot-layout.sidebar-footer.v1"
        labels={labels}
        items={items.map((item) => {
          const grow = Number(item.content.grow);
          return {
            id: item.id,
            grow: grow > 0 ? grow : undefined,
            minInlineSize: grow > 0 ? 112 : undefined,
            children: slotRenderer(item) ? (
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
            ),
          };
        })}
      />
    </ChatSidebarFooter>
  );
}
