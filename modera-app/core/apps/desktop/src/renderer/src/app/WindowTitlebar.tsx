import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ArrowRight,
  PanelBottom,
  PanelLeft,
} from "@modera/ui/icons";
import { IconButton, Tooltip } from "@modera/ui";
import { windowShortcut } from "./window-shortcuts";
import "./window-titlebar.css";

/** Window controls use Electron's native overlay (snap layouts, accessibility, OS shortcuts). */
export function WindowTitlebar(): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const [bottomPanel, setBottomPanel] = useState({
    enabled: false,
    active: false,
  });
  const bottomLabel = i18n.language.startsWith("zh")
    ? "切换底栏"
    : "Toggle bottom panel";
  useEffect(() => {
    const update = (event: Event) =>
      setBottomPanel((event as CustomEvent<typeof bottomPanel>).detail);
    window.addEventListener("modera:bottom-panel-state", update);
    window.dispatchEvent(new Event("modera:request-bottom-panel-state"));
    return () =>
      window.removeEventListener("modera:bottom-panel-state", update);
  }, []);
  const [menu, setMenu] = useState("");
  const [navigation, setNavigation] = useState({
    back: false,
    forward: false,
    sidebar: true,
  });
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const action = windowShortcut(event);
      if (
        !action ||
        (action === "modera:toggle-sidebar" && !navigation.sidebar)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      setMenu("");
      if (action === "reload") location.reload();
      else if (action === "redo") document.execCommand("redo");
      else window.dispatchEvent(new Event(action));
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [navigation.sidebar]);
  useEffect(() => {
    const update = (event: Event) =>
      setNavigation((event as CustomEvent<typeof navigation>).detail);
    window.addEventListener("modera:navigation-state", update);
    return () => window.removeEventListener("modera:navigation-state", update);
  }, []);
  useEffect(() => {
    const close = () => setMenu("");
    window.addEventListener("blur", close);
    document.addEventListener("pointerdown", close);
    return () => {
      window.removeEventListener("blur", close);
      document.removeEventListener("pointerdown", close);
    };
  }, []);
  const emit = (name: string) => {
    window.dispatchEvent(new Event(name));
    setMenu("");
  };
  const menus = [
    {
      label: t("titlebar.file"),
      items: [
        {
          label: t("titlebar.newConversation"),
          shortcut: "Ctrl+N",
          action: () => emit("modera:new-conversation"),
        },
        {
          label: t("titlebar.settings"),
          shortcut: "Ctrl+,",
          action: () => emit("modera:open-settings"),
        },
      ],
    },
    {
      label: t("titlebar.edit"),
      items: [
        {
          label: t("titlebar.undo"),
          shortcut: "Ctrl+Z",
          action: () => document.execCommand("undo"),
        },
        {
          label: t("titlebar.redo"),
          shortcut: "Ctrl+Y",
          action: () => document.execCommand("redo"),
        },
        {
          label: t("titlebar.selectAll"),
          shortcut: "Ctrl+A",
          action: () => document.execCommand("selectAll"),
        },
      ],
    },
    {
      label: t("titlebar.view"),
      items: [
        {
          label: t("titlebar.commandPalette"),
          shortcut: "Ctrl+Shift+P",
          action: () => emit("modera:open-command-palette"),
        },
        ...(navigation.sidebar
          ? [
              {
                label: t("titlebar.toggleSidebar"),
                shortcut: "Ctrl+B",
                action: () => emit("modera:toggle-sidebar"),
              },
            ]
          : []),
        {
          label: t("titlebar.reload"),
          shortcut: "Ctrl+R",
          action: () => location.reload(),
        },
      ],
    },
    {
      label: t("titlebar.help"),
      items: [
        {
          label: t("titlebar.about"),
          action: () => emit("modera:open-settings"),
        },
      ],
    },
  ];
  return (
    <header className="window-titlebar">
      <div className="window-titlebar-controls">
        {navigation.sidebar && (
          <IconButton
            type="button"
            aria-label={t("titlebar.toggleSidebar")}
            onClick={() => emit("modera:toggle-sidebar")}
          >
            <PanelLeft size={16} />
          </IconButton>
        )}
        <IconButton
          type="button"
          aria-label={t("titlebar.back")}
          disabled={!navigation.back}
          onClick={() => emit("modera:navigate-back")}
        >
          <ArrowLeft size={16} />
        </IconButton>
        <IconButton
          type="button"
          aria-label={t("titlebar.forward")}
          disabled={!navigation.forward}
          onClick={() => emit("modera:navigate-forward")}
        >
          <ArrowRight size={16} />
        </IconButton>
        <nav aria-label={t("titlebar.appMenu")}>
          {menus.map((entry) => (
            <div className="window-titlebar-menu" key={entry.label}>
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={menu === entry.label}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() =>
                  setMenu((current) =>
                    current === entry.label ? "" : entry.label,
                  )
                }
              >
                {entry.label}
              </button>
              {menu === entry.label && (
                <div
                  role="menu"
                  className="window-titlebar-menu-panel"
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  {entry.items.map((item) => (
                    <button
                      type="button"
                      role="menuitem"
                      key={item.label}
                      onClick={item.action}
                    >
                      <span>{item.label}</span>
                      {"shortcut" in item && item.shortcut && (
                        <kbd>{item.shortcut}</kbd>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </nav>
      </div>
      <div className="window-titlebar-layout-controls">
        <Tooltip content={bottomLabel} side="bottom">
          <IconButton
            type="button"
            aria-label={bottomLabel}
            aria-pressed={bottomPanel.active}
            disabled={!bottomPanel.enabled}
            onClick={() => emit("modera:toggle-bottom-panel")}
          >
            <PanelBottom size={16} />
          </IconButton>
        </Tooltip>
      </div>
    </header>
  );
}
