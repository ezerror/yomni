import { useInputPreferences } from "@yomni/ui-runtime/preference-storage";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ArrowRight,
  PanelLeft,
  Menu as MenuIcon,
} from "@yomni/ui/icons";
import { IconButton, Menu, Tooltip, type MenuItem } from "@yomni/ui";
import { windowShortcut } from "./window-shortcuts";
import "./window-titlebar.css";

export function WindowTitlebar(): React.JSX.Element {
  const shortcuts = useInputPreferences();
  const { t } = useTranslation("core");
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
  const emit = (name: string) => {
    window.dispatchEvent(new Event(name));
  };
  const menus = [
    {
      label: t("titlebar.file"),
      items: [
        {
          label: t("titlebar.newConversation"),
          shortcut: shortcuts.newChat,
          action: () => emit("yomni.new-conversation"),
        },
        {
          label: t("titlebar.settings"),
          shortcut: shortcuts.settings,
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
          shortcut: shortcuts.palette,
          action: () => emit("yomni.open-command-palette"),
        },
        ...(navigation.sidebar
          ? [
              {
                label: t("titlebar.toggleSidebar"),
                shortcut: shortcuts.sidebar,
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
  const items: MenuItem[] = [
    {
      label: t("titlebar.back"),
      icon: ArrowLeft,
      disabled: !navigation.back,
      onSelect: () => emit("yomni.navigate-back"),
    },
    {
      label: t("titlebar.forward"),
      icon: ArrowRight,
      disabled: !navigation.forward,
      onSelect: () => emit("yomni.navigate-forward"),
    },
    ...menus.map(({ label, items }, index) => ({
      label,
      separatorBefore: index === 0,
      children: items.map(({ action, ...entry }) => ({
        ...entry,
        onSelect: action,
      })),
    })),
  ];
  return (
    <header className="window-titlebar">
      <Menu
        label={t("titlebar.appMenu")}
        triggerContent={<MenuIcon size={15} />}
        popupPlacement="above-start"
        items={items}
        size="compact"
      />
      {navigation.sidebar && (
        <Tooltip content={t("titlebar.toggleSidebar") + " (Ctrl+B)"}>
          <IconButton
            variant="ghost"
            aria-label={t("titlebar.toggleSidebar")}
            onClick={() => emit("yomni.toggle-sidebar")}
          >
            <PanelLeft size={14} />
          </IconButton>
        </Tooltip>
      )}
    </header>
  );
}
