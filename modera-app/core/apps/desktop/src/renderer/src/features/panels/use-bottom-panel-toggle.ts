import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { localizeMetadata } from "@modera/contracts";
import { useStableEvent } from "../chat/useStableEvent";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import { paneIds } from "./dock-layout";
import { usePanels } from "./PanelProvider";

export function useBottomPanelToggle() {
  const panels = usePanels();
  const { descriptors } = usePluginUi();
  const { i18n } = useTranslation();
  const active =
    panels.layout.visible.bottom &&
    !!panels.layout.regions.bottom &&
    panels.layout.expandedRegion !== "right";
  const terminal = descriptors.find(
    (item) => item.id === "pal.terminal.panel" && item.slot === "panel",
  );
  const hasTabs = paneIds(panels.layout.regions.bottom).some(
    (pane) => panels.layout.paneTabs[pane]?.length,
  );
  const enabled = hasTabs || !!terminal;
  const publish = useStableEvent(() => {
    window.dispatchEvent(
      new CustomEvent("modera:bottom-panel-state", {
        detail: { enabled, active },
      }),
    );
  });
  const toggle = useStableEvent(() => {
    if (!enabled) return;
    if (active) {
      panels.toggleRegion("bottom");
      return;
    }
    panels.geometry({ expandedRegion: null });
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
    window.addEventListener("modera:toggle-bottom-panel", toggle);
    window.addEventListener("modera:request-bottom-panel-state", publish);
    return () => {
      window.removeEventListener("modera:toggle-bottom-panel", toggle);
      window.removeEventListener("modera:request-bottom-panel-state", publish);
      window.dispatchEvent(
        new CustomEvent("modera:bottom-panel-state", {
          detail: { enabled: false, active: false },
        }),
      );
    };
  }, [toggle, publish]);
  useEffect(publish, [enabled, active, publish]);
}
