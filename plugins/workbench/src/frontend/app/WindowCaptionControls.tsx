import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import type { PlatformWindowState } from "@yomni/contracts/platform-window";
import { Copy, Minus, Square, X } from "@yomni/ui/icons";
import { IconButton } from "@yomni/ui/primitives";
import { Tooltip } from "@yomni/ui/tooltip";
import "./window-titlebar.css";

/** Kept at the window root so sign-in also has working caption controls. */
export function WindowCaptionControls() {
  const platform = useApplicationPlatform();
  const { t } = useTranslation("core");
  const [state, setState] = useState<PlatformWindowState>();

  useEffect(() => {
    let active = true;
    let receivedChange = false;
    let stop: (() => void) | undefined;
    void platform
      .info()
      .then(async ({ platform: hostPlatform }) => {
        if (!active || hostPlatform !== "win32") return;
        stop = platform.window.onChanged((next) => {
          receivedChange = true;
          setState(next);
        });
        const initial = await platform.window.state();
        if (active && !receivedChange) setState(initial);
      })
      .catch(console.warn);
    return () => {
      active = false;
      stop?.();
    };
  }, [platform]);

  if (!state || state.fullscreen) return null;
  const controls = [
    {
      label: t("titlebar.minimizeWindow"),
      action: platform.window.minimize,
      icon: Minus,
    },
    state.maximized
      ? {
          label: t("titlebar.restoreWindow"),
          action: platform.window.restore,
          icon: Copy,
        }
      : {
          label: t("titlebar.maximizeWindow"),
          action: platform.window.maximize,
          icon: Square,
        },
    {
      label: t("titlebar.closeWindow"),
      action: platform.window.close,
      icon: X,
    },
  ];

  return (
    <div
      className="window-caption-controls"
      role="group"
      aria-label={t("titlebar.windowControls")}
    >
      {controls.map(({ label, action, icon: Glyph }, index) => (
        <Tooltip key={index} content={label} side="bottom">
          <IconButton
            type="button"
            variant="ghost"
            aria-label={label}
            onClick={() => void action().catch(console.warn)}
          >
            <Glyph size={14} aria-hidden />
          </IconButton>
        </Tooltip>
      ))}
    </div>
  );
}
