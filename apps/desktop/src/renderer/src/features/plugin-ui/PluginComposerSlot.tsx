import type { ModelSelection } from "@anypal/contracts";
import { ChatComposerAccessoryDock, ChatOverlayStack } from "@anypal/ui/chat";
import { createPortal } from "react-dom";
import { useLayoutEffect, useRef } from "react";
import { usePluginUi } from "./PluginUiProvider";
import { PluginDocument } from "./PluginDocument";
import {
  PluginAudioInput,
  type AudioComposerCallbacks,
} from "./PluginAudioInput";
import "./plugin-slots.css";

export function PluginComposerSlot({
  selection,
  disabled,
}: {
  selection: ModelSelection;
  disabled: boolean;
}) {
  const { descriptors, sessionId } = usePluginUi();
  const accessories = useRef<HTMLDivElement>(null);
  const items = descriptors.filter(
    (item) =>
      item.slot === "pal.conversation.composer" &&
      sessionId &&
      !item.audioInput,
  );
  const itemKey = items.map((item) => item.id).join(",");
  useLayoutEffect(() => {
    const element = accessories.current;
    const workspace = element?.closest<HTMLElement>(".workspace");
    if (!element || !workspace) return;
    const measure = () =>
      workspace.style.setProperty(
        "--chat-accessory-reserve",
        `${Math.ceil(element.getBoundingClientRect().width + 12) * 2}px`,
      );
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => {
      observer.disconnect();
      workspace.style.removeProperty("--chat-accessory-reserve");
    };
  }, [itemKey]);
  if (!items.length) return null;
  return (
    <div ref={accessories} className="plugin-composer-accessories">
      {items.map((item) => (
        <PluginDocument
          key={`${sessionId}:${item.id}`}
          id={item.id}
          selection={selection}
          disabled={disabled}
        />
      ))}
    </div>
  );
}

/** Host-owned plugin controls immediately before the primary composer action. */
export function PluginComposerActionsSlot({
  disabled,
  onVoiceChange,
  onInsertText,
}: { disabled: boolean } & AudioComposerCallbacks) {
  const { descriptors, sessionId } = usePluginUi();
  const items = descriptors.filter(
    (item) => item.slot === "pal.conversation.composer" && item.audioInput,
  );
  if (!items.length) return null;
  return (
    <div className="plugin-composer-actions">
      {items.map((item) => (
        <PluginAudioInput
          key={`${sessionId}:${item.id}`}
          descriptor={item}
          disabled={disabled}
          onVoiceChange={onVoiceChange}
          onInsertText={onInsertText}
        />
      ))}
    </div>
  );
}
/** Shared position below the composer; every active plugin uses the same rules. */
export function PluginComposerDockSlot() {
  const { descriptors, sessionId } = usePluginUi();
  const items = descriptors.filter(
    (item) => item.slot === "pal.conversation.composer.dock",
  );
  if (!items.length) return null;
  return (
    <ChatComposerAccessoryDock>
      {items.map((item) => (
        <PluginDocument
          key={`${sessionId}:${item.id}`}
          id={item.id}
          projectScope
        />
      ))}
    </ChatComposerAccessoryDock>
  );
}
export function PluginOverlaySlot() {
  const { descriptors, sessionId } = usePluginUi();
  return createPortal(
    <ChatOverlayStack>
      {descriptors
        .filter((item) => item.slot === "pal.window.overlay")
        .map((item) => (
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
