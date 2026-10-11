import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, PanelLeft } from "lucide-react";
import "./window-titlebar.css";

/** Window controls use Electron's native overlay (snap layouts, accessibility, OS shortcuts). */
export function WindowTitlebar(): React.JSX.Element {
  const [menu, setMenu] = useState("");
  const [navigation, setNavigation] = useState({
    back: false,
    forward: false,
    sidebar: true,
  });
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
      label: "文件",
      items: [
        {
          label: "新对话",
          shortcut: "Ctrl+N",
          action: () => emit("modera:new-conversation"),
        },
        {
          label: "设置",
          shortcut: "Ctrl+,",
          action: () => emit("modera:open-settings"),
        },
      ],
    },
    {
      label: "编辑",
      items: [
        {
          label: "撤销",
          shortcut: "Ctrl+Z",
          action: () => document.execCommand("undo"),
        },
        {
          label: "重做",
          shortcut: "Ctrl+Y",
          action: () => document.execCommand("redo"),
        },
        {
          label: "全选",
          shortcut: "Ctrl+A",
          action: () => document.execCommand("selectAll"),
        },
      ],
    },
    {
      label: "视图",
      items: [
        {
          label: "命令面板",
          shortcut: "Ctrl+Shift+P",
          action: () => emit("modera:open-command-palette"),
        },
        ...(navigation.sidebar
          ? [
              {
                label: "切换侧边栏",
                shortcut: "Ctrl+B",
                action: () => emit("modera:toggle-sidebar"),
              },
            ]
          : []),
        {
          label: "重新加载",
          shortcut: "Ctrl+R",
          action: () => location.reload(),
        },
      ],
    },
    {
      label: "帮助",
      items: [
        { label: "关于 Modera", action: () => emit("modera:open-settings") },
      ],
    },
  ];
  return (
    <header className="window-titlebar">
      <div className="window-titlebar-controls">
        {navigation.sidebar && (
          <button
            type="button"
            aria-label="切换侧边栏"
            onClick={() => emit("modera:toggle-sidebar")}
          >
            <PanelLeft size={16} />
          </button>
        )}
        <button
          type="button"
          aria-label="返回"
          disabled={!navigation.back}
          onClick={() => emit("modera:navigate-back")}
        >
          <ArrowLeft size={16} />
        </button>
        <button
          type="button"
          aria-label="前进"
          disabled={!navigation.forward}
          onClick={() => emit("modera:navigate-forward")}
        >
          <ArrowRight size={16} />
        </button>
        <nav aria-label="应用菜单">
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
    </header>
  );
}
