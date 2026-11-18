import { createPortal } from "react-dom";
import { ChatOverlayStack } from "@yomni/ui/chat";
import "./plugin-slots.css";
import { ChatSidebarFooterExtensions } from "@yomni/ui/chat";
import { SettingsExtensionItems } from "@yomni/ui/settings";
import { usePluginUi, useUiPosition } from "./PluginUiProvider";
import { PluginUiProvider } from "./PluginUiProvider";
import { PluginDocument } from "./PluginDocument";
import type { ProjectScopeResolver } from "../../scope";

export function PluginSidebarFooterSlot() {
  const items = useUiPosition("yomni.sidebar.footer.action");
  if (!items.length) return null;
  return (
    <ChatSidebarFooterExtensions>
      {items.map((item) => (
        <PluginDocument key={item.id} id={item.id} projectScope />
      ))}
    </ChatSidebarFooterExtensions>
  );
}

/** Compatibility adapter for legacy UI declarations; new entries use sidebar-footer slots. */
export function PluginSidebarFooterMount({
  projectId,
  sessionId,
  openConversation,
  resolveProjectId,
}: {
  projectId: string;
  sessionId: string;
  openConversation: (id: string, messageId?: string) => Promise<boolean>;
  resolveProjectId?: ProjectScopeResolver;
}) {
  return (
    <PluginUiProvider
      projectId={projectId}
      resolveProjectId={resolveProjectId}
      sessionId={sessionId}
      openConversation={openConversation}
    >
      <PluginSidebarFooterSlot />
    </PluginUiProvider>
  );
}

export function PluginSettingsItemSlot({
  section,
}: {
  section: "general" | "theme";
}) {
  const items = useUiPosition(`yomni.settings.${section}.item`);
  if (!items.length) return null;
  return (
    <SettingsExtensionItems>
      {items.map((item) => (
        <PluginDocument key={item.id} id={item.id} projectScope />
      ))}
    </SettingsExtensionItems>
  );
}

export function PluginOverlaySlot() {
  const { sessionId } = usePluginUi();
  const descriptors = useUiPosition("yomni.window.overlay");
  return createPortal(
    <ChatOverlayStack>
      {descriptors.map((item) => (
        <PluginDocument
          key={`${sessionId}:${item.id}`}
          id={item.id}
          overlay
          projectScope
        />
      ))}
    </ChatOverlayStack>,
    document.body,
  );
}
