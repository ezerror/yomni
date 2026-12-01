import { PanelDockContent } from "@yomni/ui/panel-dock";
import { usePanels } from "./PanelProvider";

export function MainPanelContent({ labelledBy }: { labelledBy: string }) {
  const { activeMainPanel } = usePanels();
  if (!activeMainPanel) return null;
  return (
    <PanelDockContent
      aria-labelledby={labelledBy}
      className="panel-content panel-main-content"
      data-main-panel-target={activeMainPanel}
    />
  );
}
