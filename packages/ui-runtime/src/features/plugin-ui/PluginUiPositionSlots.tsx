import { createPortal } from "react-dom";
import { ChatOverlayStack } from "@yomni/ui/chat";
import "./plugin-slots.css";
import { SettingsExtensionItems } from "@yomni/ui/settings";
import { usePluginUi, useMountedUiSlot } from "./PluginUiProvider";
import { PluginDocument } from "./PluginDocument";
import { ComposerContribution } from "./ComposerContribution";

export function PluginComposerEdgeSlot() {
  const items = useMountedUiSlot("yomni.app-conversations.composer-edge");
  if (!items.length) return null;
  return (
    <div className="plugin-composer-edge">
      <div className="plugin-composer-edge-items">
        {items.map((item) => (
          <ComposerContribution key={item.id} item={item} />
        ))}
      </div>
    </div>
  );
}

export function PluginSettingsItemSlot({
  section,
}: {
  section: "general" | "theme";
}) {
  const items = useMountedUiSlot(`yomni.settings.${section}.items`);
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
  const { sessionId } = usePluginUi({ select: "scope" });
  const descriptors = useMountedUiSlot(
    "yomni.app-conversations.window-overlays",
  );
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
