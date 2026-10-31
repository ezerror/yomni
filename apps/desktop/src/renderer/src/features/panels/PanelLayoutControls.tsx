import { PanelDockAction } from "@anypal/ui/panel-dock";
import { Tooltip } from "@anypal/ui/tooltip";
import { PanelBottom, PanelRight } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import { usePanels } from "./PanelProvider";
import { regionForPane, visibleExpandedPane } from "./dock-layout";

export function PanelLayoutControls() {
  const panels = usePanels();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const expandedPane = visibleExpandedPane(panels.layout);
  const bottom = zh ? "切换底栏" : "Toggle terminal drawer";
  const right = zh ? "切换侧栏" : "Toggle sidebar panel";
  return (
    <div className="panel-layout-controls">
      <Tooltip content={bottom} side="left">
        <PanelDockAction
          aria-label={bottom}
          aria-pressed={
            panels.layout.visible.bottom &&
            panels.layout.expandedRegion !== "right" &&
            (!expandedPane ||
              regionForPane(panels.layout, expandedPane) === "bottom")
          }
          onClick={() =>
            window.dispatchEvent(new Event("pal.toggle-bottom-panel"))
          }
        >
          <PanelBottom size={16} />
        </PanelDockAction>
      </Tooltip>
      <Tooltip content={right} side="left">
        <PanelDockAction
          aria-label={right}
          aria-pressed={panels.layout.visible.right}
          onClick={() => {
            panels.geometry({ expandedPane: null, expandedRegion: null });
            panels.toggleRegion("right");
          }}
        >
          <PanelRight size={16} />
        </PanelDockAction>
      </Tooltip>
    </div>
  );
}
