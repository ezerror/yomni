import { PanelDockContent } from "@yomni/ui/panel-dock";
import { usePanels } from "./PanelProvider";
import { PanelSplit } from "./DockTreeView";
import type { DockNode } from "./dock-layout";

function MainPanelTree({
  node,
  resize,
}: {
  node: DockNode;
  resize: (id: string, ratio: number) => void;
}) {
  if (node.kind === "pane")
    return <div className="panel-content panel-main-split-leaf" data-main-panel-target={node.id} />;
  return (
    <PanelSplit
      node={node}
      resize={resize}
      first={<MainPanelTree node={node.first} resize={resize} />}
      second={<MainPanelTree node={node.second} resize={resize} />}
    />
  );
}

export function MainPanelContent({ labelledBy }: { labelledBy: string }) {
  const { activeMainPanel, mainPanelTree, resizeMainSplit } = usePanels();
  if (!activeMainPanel) return null;
  if (mainPanelTree)
    return (
      <PanelDockContent aria-labelledby={labelledBy} className="panel-content panel-main-content panel-main-split-content">
        <MainPanelTree node={mainPanelTree} resize={resizeMainSplit} />
      </PanelDockContent>
    );
  return (
    <PanelDockContent
      aria-labelledby={labelledBy}
      className="panel-content panel-main-content"
      data-main-panel-target={activeMainPanel}
    />
  );
}
