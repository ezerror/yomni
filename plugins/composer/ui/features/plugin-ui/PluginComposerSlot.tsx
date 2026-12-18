import type { ModelSelection } from "@yomni/contracts";
import { ChatComposerAccessoryDock, OverflowActionBar } from "@yomni/ui/chat";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import {
  PluginDocument,
  useActionBarLabels,
  useMountedUiSlot,
  usePluginUi,
  useSlotOwnerNames,
} from "@yomni/ui-runtime";
import {
  PluginAudioInput,
  type AudioPreview,
  type AudioComposerCallbacks,
} from "./PluginAudioInput";
import "./plugin-slots.css";

const Controls = createContext<ReturnType<typeof useMountedUiSlot>>([]);

/** Voice and accessory groups share the same mount in this composer only. */
export function ComposerControls({ children }: { children: React.ReactNode }) {
  const items = useMountedUiSlot("yomni.composer.controls");
  return <Controls.Provider value={items}>{children}</Controls.Provider>;
}

export function PluginComposerSlot({
  selection,
  disabled,
}: {
  selection: ModelSelection;
  disabled: boolean;
}) {
  const { projectId, sessionId } = usePluginUi();
  const labels = useActionBarLabels("composer");
  const accessories = useRef<HTMLDivElement>(null);
  const items = useContext(Controls).filter(item => sessionId && !item.audioInput);
  const names = useSlotOwnerNames(items, projectId, sessionId);
  const itemKey = items.map((item) => item.id).join(",");
  useLayoutEffect(() => {
    const element = accessories.current;
    const workspace = element?.closest<HTMLElement>(".workspace");
    if (!element || !workspace) return;
    const measure = () => {
      const width = element.getBoundingClientRect().width;
      workspace.style.setProperty(
        "--chat-accessory-reserve",
        `${width ? Math.ceil(width + 12) * 2 : 0}px`,
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      workspace.style.removeProperty("--chat-accessory-reserve");
    };
  }, [itemKey]);
  if (!items.length) return null;
  return (
    <div ref={accessories} className="plugin-composer-accessories">
      <OverflowActionBar
        labels={labels}
        preferenceKey="yomni.slot-layout.composer-controls.v1"
        editorGroup={{ title: labels.edit, order: 2 }}
        placement="above-end"
        widthBudget={100}
        items={items.map((item) => ({
          id: item.id,
          label: names.get(item.owner),
          children: (
            <PluginDocument
              mounted={item}
              key={`${sessionId}:${item.id}`}
              id={item.id}
              selection={selection}
              disabled={disabled}
            />
          ),
        }))}
      />
    </div>
  );
}

/** Host-owned plugin controls immediately before the primary composer action. */
export function PluginComposerActionsSlot({
  disabled,
  onVoiceChange,
  onInsertText,
}: { disabled: boolean } & AudioComposerCallbacks) {
  const { projectId, sessionId } = usePluginUi();
  const labels = useActionBarLabels("voice");
  const items = useContext(Controls).filter(item => item.audioInput);
  const names = useSlotOwnerNames(items, projectId, sessionId);
  const [expanded, setExpanded] = useState<string>();
  const active = useRef<string | undefined>(undefined);
  const changeVoice = (id: string, preview: AudioPreview | null) => {
    if (!preview && active.current !== id) return;
    if (active.current && active.current !== id) return;
    active.current = preview ? id : undefined;
    setExpanded(active.current);
    onVoiceChange?.(preview);
  };
  if (!items.length) return null;
  return (
    <div className="plugin-composer-actions">
      <OverflowActionBar
        labels={labels}
        placement="above-end"
        widthBudget={100}
        expandedItemId={expanded}
        preferenceKey="yomni.slot-layout.composer-voice.v1"
        editorGroup={{ title: labels.edit, order: 3 }}
        items={items.map((item) => ({
          id: item.id,
          label: names.get(item.owner),
          children: (
            <PluginAudioInput
              key={`${sessionId}:${item.id}`}
              descriptor={item}
              disabled={disabled}
              onVoiceChange={(preview) => changeVoice(item.id, preview)}
              onInsertText={onInsertText}
            />
          ),
        }))}
      />
    </div>
  );
}
/** Shared position below the composer; every active plugin uses the same rules. */
export function PluginComposerDockSlot() {
  const { projectId, sessionId } = usePluginUi();
  const labels = useActionBarLabels("dock");
  const items = useMountedUiSlot("yomni.composer.dock");
  const names = useSlotOwnerNames(items, projectId, sessionId);
  if (!items.length) return null;
  return (
    <ChatComposerAccessoryDock>
      <OverflowActionBar
        collapseEmpty
        labels={labels}
        placement="above-end"
        preferenceKey="yomni.slot-layout.composer-dock.v1"
        editorGroup={{ title: labels.edit, order: 4 }}
        items={items.map((item) => ({
          id: item.id,
          label: names.get(item.owner),
          children: (
            <PluginDocument
              mounted={item}
              key={`${sessionId}:${item.id}`}
              id={item.id}
              projectScope
            />
          ),
        }))}
      />
    </ChatComposerAccessoryDock>
  );
}
