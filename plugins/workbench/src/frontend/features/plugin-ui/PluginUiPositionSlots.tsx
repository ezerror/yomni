import { ChatSidebarFooterExtensions } from "@anypal/ui/chat";
import { SettingsExtensionItems } from "@anypal/ui/settings";
import { usePluginUi } from "./PluginUiProvider";
import { PluginUiProvider } from "./PluginUiProvider";
import { PluginDocument } from "./PluginDocument";

export function PluginSidebarFooterSlot() {
  const { descriptors } = usePluginUi();
  const items = descriptors.filter(
    (item) => item.slot === "pal.sidebar.footer.action",
  );
  if (!items.length) return null;
  return (
    <ChatSidebarFooterExtensions>
      {items.map((item) => (
        <PluginDocument key={item.id} id={item.id} projectScope />
      ))}
    </ChatSidebarFooterExtensions>
  );
}

/** The sidebar lives outside the conversation content provider in the app shell. */
export function PluginSidebarFooterMount({
  projectId,
  sessionId,
  openConversation,
}: {
  projectId: string;
  sessionId: string;
  openConversation: (id: string, messageId?: string) => Promise<boolean>;
}) {
  return (
    <PluginUiProvider
      projectId={projectId}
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
  const { descriptors } = usePluginUi();
  const slot = `pal.settings.${section}.item`;
  const items = descriptors.filter((item) => item.slot === slot);
  if (!items.length) return null;
  return (
    <SettingsExtensionItems>
      {items.map((item) => (
        <PluginDocument key={item.id} id={item.id} projectScope />
      ))}
    </SettingsExtensionItems>
  );
}
