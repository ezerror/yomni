import type { ModelSelection } from "@modera/contracts";
import { createPortal } from "react-dom";
import { usePluginUi } from "./PluginUiProvider";
import { PluginDocument } from "./PluginDocument";
import "./plugin-slots.css";

export function PluginComposerSlot({ selection, disabled }: { selection: ModelSelection; disabled: boolean }) {
  const { descriptors, sessionId } = usePluginUi();
  if (!sessionId) return null;
  const items = descriptors.filter(item => item.slot === "conversation.composer");
  if (!items.length) return null;
  return <div className="plugin-composer-accessories">{items.map(item => <PluginDocument key={`${sessionId}:${item.id}`} id={item.id} selection={selection} disabled={disabled} />)}</div>;
}
export function PluginOverlaySlot() {
  const { descriptors, sessionId } = usePluginUi();
  if (!sessionId) return null;
  return createPortal(<>{descriptors.filter(item => item.slot === "window.overlay").map(item =>
    <div className="plugin-overlay-surface" key={`${sessionId}:${item.id}`}><PluginDocument id={item.id} overlay /></div>
  )}</>, document.body);
}
