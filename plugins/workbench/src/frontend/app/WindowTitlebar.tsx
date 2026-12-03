import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, PanelLeft } from "@yomni/ui/icons";
import { IconButton } from "@yomni/ui/primitives";
import { windowShortcut } from "./window-shortcuts";
import "./window-titlebar.css";

export function WindowTitlebar(): React.JSX.Element {
  const { t } = useTranslation("core");
  const [menu, setMenu] = useState("");
  const [navigation, setNavigation] = useState({
    back: false,
    forward: false,
    sidebar: true,
  });
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const action = windowShortcut(event);
      if (!action || (action === "yomni.toggle-sidebar" && !navigation.sidebar))
        return;
      event.preventDefault();
      event.stopPropagation();
      setMenu("");
      if (action === "reload") location.reload();
      else if (action === "redo") document.execCommand("redo");
      else window.dispatchEvent(new Event(action));
    };
    // Let focused controls and plugin editors handle their shortcuts first.
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [navigation.sidebar]);
  useEffect(() => {
    const update = (event: Event) => {
      const next = (event as CustomEvent<typeof navigation>).detail;
      setNavigation((previous) =>
        previous.back === next.back &&
        previous.forward === next.forward &&
        previous.sidebar === next.sidebar
          ? previous
          : next,
      );
    };
    window.addEventListener("yomni.navigation-state", update);
    return () => window.removeEventListener("yomni.navigation-state", update);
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
          action: () => emit("yomni.new-conversation"),
        },
        {
          label: t("titlebar.settings"),
          shortcut: "Ctrl+,",
          action: () => emit("yomni.open-settings"),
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
          action: () => emit("yomni.open-command-palette"),
        },
        ...(navigation.sidebar
          ? [
              {
                label: t("titlebar.toggleSidebar"),
                shortcut: "Ctrl+B",
                action: () => emit("yomni.toggle-sidebar"),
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
          action: () => emit("yomni.open-settings"),
        },
      ],
    },
  ];
  return (
    <header className="window-titlebar">
      <div className="window-titlebar-controls">
        <IconButton
          type="button"
          aria-label={t("titlebar.back")}
          disabled={!navigation.back}
          onClick={() => emit("yomni.navigate-back")}
        >
          <ArrowLeft size={16} />
        </IconButton>
        <IconButton
          type="button"
          aria-label={t("titlebar.forward")}
          disabled={!navigation.forward}
          onClick={() => emit("yomni.navigate-forward")}
        >
          <ArrowRight size={16} />
        </IconButton>
        {navigation.sidebar && (
          <IconButton
            type="button"
            aria-label={t("titlebar.toggleSidebar")}
            onClick={() => emit("yomni.toggle-sidebar")}
          >
            <PanelLeft size={16} />
          </IconButton>
        )}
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
      <span className="window-titlebar-drag-space" aria-hidden="true" />
    </header>
  );
}
