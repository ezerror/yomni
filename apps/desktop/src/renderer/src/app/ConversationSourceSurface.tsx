import { useEffect, useRef } from "react";
import { usePluginUi } from "../features/plugin-ui/PluginUiProvider";
import { usePanels } from "../features/panels/PanelProvider";
import type { ConversationRoute } from "./conversation-routing";

export function ConversationSourceSurface({
  request,
  surface,
}: {
  request: number;
  surface: ConversationRoute["surface"];
}) {
  const panels = usePanels();
  const ui = usePluginUi();
  const handled = useRef(0);
  useEffect(() => {
    if (!surface || handled.current === request) return;
    const descriptor = ui.descriptors.find(
      (item) =>
        item.id === surface.descriptor.id &&
        item.owner === surface.descriptor.owner,
    );
    if (!descriptor) return;
    handled.current = request;
    if (descriptor.slot === "pal.ui.panel")
      panels.open(
        descriptor.id,
        descriptor.launcher?.title ?? descriptor.id,
        surface.resource,
      );
    else if (descriptor.slot === "pal.conversation.header")
      ui.open(descriptor.id);
  }, [request, surface, ui.descriptors, ui.open, panels.open]);
  return null;
}
