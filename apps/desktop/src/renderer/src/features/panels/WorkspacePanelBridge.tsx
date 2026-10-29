import { useEffect, useRef } from "react";
import { usePanels } from "./PanelProvider";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";

/** Opens a directory through the installed public file-manager contribution. */
export function WorkspacePanelBridge({
  request,
  path,
  label,
  onUnavailable,
}: {
  request: number;
  path: string | undefined;
  label: string;
  onUnavailable: () => void;
}) {
  const panels = usePanels();
  const { descriptors, uiReady, catalogError, sessionId } = usePluginUi();
  const handled = useRef(0);
  useEffect(() => {
    if (!request) {
      handled.current = 0;
      return;
    }
    if (
      handled.current === request ||
      !path ||
      !sessionId ||
      (!uiReady && !catalogError)
    )
      return;
    handled.current = request;
    if (!uiReady) {
      onUnavailable();
      return;
    }
    const manager = descriptors.find(
      (item) => item.slot === "pal.ui.panel" && item.accepts === "file",
    );
    if (manager) panels.open(manager.id, label, undefined, undefined, "right");
    else onUnavailable();
  }, [
    request,
    path,
    label,
    sessionId,
    uiReady,
    catalogError,
    descriptors,
    panels.open,
    onUnavailable,
  ]);
  return null;
}
