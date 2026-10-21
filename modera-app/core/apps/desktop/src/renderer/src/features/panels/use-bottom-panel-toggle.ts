import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { localizeMetadata } from "@modera/contracts";
import { useStableEvent } from "../chat/useStableEvent";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { paneIds, visibleExpandedPane, regionForPane } from "./dock-layout";
import { usePanels } from "./PanelProvider";

export function useBottomPanelToggle() {
  const panels = usePanels();
  const { descriptors } = usePluginUi();
  const { i18n } = useTranslation();
  const expandedPane = visibleExpandedPane(panels.layout);
  const active =
    panels.layout.visible.bottom &&
    !!panels.layout.regions.bottom &&
    panels.layout.expandedRegion !== "right" &&
    (!expandedPane || regionForPane(panels.layout, expandedPane) === "bottom");
  const terminal = descriptors.find(
    (item) => item.id === "pal.terminal.panel" && item.slot === "pal.ui.panel",
  );
  const hasTabs = paneIds(panels.layout.regions.bottom).some(
    (pane) => panels.layout.paneTabs[pane]?.length,
  );
  const enabled = hasTabs || !!terminal;
  const toggle = useStableEvent(() => {
    if (!enabled) return;
    panels.geometry({ expandedRegion: null, expandedPane: null });
    if (active) {
      panels.toggleRegion("bottom");
      return;
    }
    panels.showRegion("bottom");
    if (!hasTabs && terminal) {
      panels.open(
        terminal.id,
        terminal.launcher
          ? localizeMetadata(terminal.launcher, i18n.language).title
          : i18n.language.startsWith("zh")
            ? "终端"
            : "Terminal",
        JSON.stringify({ instanceKey: crypto.randomUUID() }),
        undefined,
        "bottom",
      );
    }
  });
  useEffect(() => {
    window.addEventListener("pal.toggle-bottom-panel", toggle);
    return () => {
      window.removeEventListener("pal.toggle-bottom-panel", toggle);
    };
  }, [toggle]);
}
