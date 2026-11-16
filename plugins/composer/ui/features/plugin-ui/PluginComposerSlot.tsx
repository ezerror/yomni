import type { ModelSelection } from "@yomni/contracts";
import { ChatComposerAccessoryDock } from "@yomni/ui/chat";
import { useLayoutEffect, useRef } from "react";
import { usePluginUi, useUiPosition } from "@yomni/ui-runtime";
import { PluginDocument } from "@yomni/ui-runtime";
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
  const { sessionId } = usePluginUi();
  const accessories = useRef<HTMLDivElement>(null);
  const items = useUiPosition("yomni.conversation.composer").filter(item => sessionId && !item.audioInput);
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
  const { sessionId } = usePluginUi();
  const items = useUiPosition("yomni.conversation.composer").filter(item => item.audioInput);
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
  const { sessionId } = usePluginUi();
  const items = useUiPosition("yomni.conversation.composer.dock");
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
