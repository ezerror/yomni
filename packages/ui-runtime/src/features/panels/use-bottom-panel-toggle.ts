import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { localizeMetadata } from "@yomni/contracts";
import { useStableEvent } from "../../hooks/useStableEvent";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { paneIds, visibleExpandedPane, regionForPane } from "./dock-layout";
import { usePanels } from "./PanelProvider";
import { defaultPanel } from "./default-panel";

export function useBottomPanelToggle() {
  const panels = usePanels();
  const { descriptors } = usePluginUi({ select: "binding" });
  const { i18n } = useTranslation();
  const expandedPane = visibleExpandedPane(panels.layout);
  const active =
    panels.layout.visible.bottom &&
    !!panels.layout.regions.bottom &&
    panels.layout.expandedRegion !== "right" &&
    (!expandedPane || regionForPane(panels.layout, expandedPane) === "bottom");
  const entry = defaultPanel(descriptors, "bottom");
  const hasTabs = paneIds(panels.layout.regions.bottom).some(
    (pane) => panels.layout.paneTabs[pane]?.length,
  );
  const enabled = hasTabs || !!entry;
  const toggle = useStableEvent(() => {
    if (!enabled) return;
    panels.geometry({ expandedRegion: null, expandedPane: null });
    if (active) {
      panels.toggleRegion("bottom");
      return;
    }
    panels.showRegion("bottom");
    if (!hasTabs && entry) {
      panels.open(
        entry.id,
        localizeMetadata(entry.launcher!, i18n.language).title,
        entry.launcher?.multiple
          ? JSON.stringify({ instanceKey: crypto.randomUUID() })
          : undefined,
        undefined,
        "bottom",
      );
    }
  });
  useEffect(() => {
    window.addEventListener("yomni.toggle-bottom-panel", toggle);
    return () => {
      window.removeEventListener("yomni.toggle-bottom-panel", toggle);
    };
  }, [toggle]);
}
