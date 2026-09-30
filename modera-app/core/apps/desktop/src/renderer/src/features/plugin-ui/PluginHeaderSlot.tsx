import { Tooltip } from "@modera/ui";
import { useEffect, useRef } from "react";
import { Box, ListChecks } from "lucide-react";
import type { PluginUiDescriptor } from "@modera/contracts";
import { usePluginUi } from "./PluginUiProvider";
import { usePluginView } from "./usePluginView";
import { PluginView } from "./PluginView";
import "./plugin-ui.css";
import { PluginFrontend } from "./PluginFrontend";
import { useTranslation } from "react-i18next";

export function PluginHeaderSlot(): React.JSX.Element | null {
  const { descriptors, sessionId } = usePluginUi();
  if (!sessionId) return null;
  return (
    <div className="plugin-header-slot">
      {descriptors
        .filter((item) => item.slot === "conversation.header")
        .map((item) => (
          <HeaderItem key={`${sessionId}:${item.id}`} item={item} />
        ))}
    </div>
  );
}
function HeaderItem({
  item,
}: {
  item: PluginUiDescriptor;
}): React.JSX.Element | null {
  const { view, error, busy, act } = usePluginView(item.id);
  const { openId, open, sessionId } = usePluginUi();
  const { i18n } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const shown = openId === item.id;
  useEffect(() => {
    if (!shown) return;
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) open("");
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") open("");
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [shown, open]);
  const Icon = item.icon === "checklist" ? ListChecks : Box;
  if (!view)
    return error ? (
      <Tooltip content={error}><span className="plugin-view-error" >
        !
      </span></Tooltip>
    ) : null;
  return (
    <div className="plugin-header-item" ref={ref}>
      <Tooltip content={`${view.title} · ${view.badge ?? ""}`}><button
        className="plugin-header-button"

        aria-label={view.title}
        aria-expanded={shown}
        onClick={() => open(shown ? "" : item.id)}
      >
        <Icon size={18} />
        <small>{view.badge}</small>
      </button></Tooltip>
      {shown && (
        <section
          className={`plugin-popover ${view.width === "wide" ? "plugin-popover-wide" : ""}`}
          role="dialog"
          aria-label={view.title}
        >
          <header>
            <strong>{view.title}</strong>
            <small>{view.badge}</small>
          </header>
          {item.frontend ? (
            <PluginFrontend
              request={{ id: item.id, sessionId, locale: i18n.language }}
            />
          ) : (
            <PluginView nodes={view.children} busy={busy} act={act} />
          )}
          {error && (
            <p role="alert" className="plugin-view-error">
              {error}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
