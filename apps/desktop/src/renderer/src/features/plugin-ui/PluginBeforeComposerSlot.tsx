import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginUiDescriptor } from "@anypal/contracts";
import { usePluginUi } from "./PluginUiProvider";
import { usePluginView } from "./usePluginView";
import { PluginView } from "./PluginView";
import { HostToolRenderer } from "./HostToolRenderer";

/** Session-scoped inline plugin surfaces above the native chat input. */
export function PluginBeforeComposerSlot() {
  const { descriptors, sessionId } = usePluginUi();
  if (!sessionId) return null;
  const items = descriptors.filter(
    (item) => item.slot === "pal.conversation.before-composer",
  );
  const floating = items.filter(
    (item) => item.beforeComposerLayout === "floating",
  );
  return (
    <div className="plugin-before-composer">
      {items
        .filter((item) => item.beforeComposerLayout !== "floating")
        .map((item) => (
          <InlineItem key={`${sessionId}:${item.id}`} item={item} />
        ))}
      {floating.length > 0 && (
        <div className="plugin-before-composer-floating">
          <div className="plugin-before-composer-floating-row">
            {floating.map((item) => (
              <InlineItem key={`${sessionId}:${item.id}`} item={item} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
function InlineItem({ item }: { item: PluginUiDescriptor }) {
  const { view, busy, error, act } = usePluginView(item.id);
  const { i18n } = useTranslation();
  const [open, setOpen] = useState(true);
  const fallback = view ? (
    <PluginView nodes={view.children} busy={busy} act={act} />
  ) : null;
  if (!view) return error ? <p role="alert">{error}</p> : null;
  if (view.hidden) return null;
  return (
    <div
      className={
        item.beforeComposerLayout === "floating"
          ? "plugin-before-composer-floating-item"
          : "plugin-before-composer-inline-item"
      }
    >
      {item.hostRenderer ? (
        <HostToolRenderer
          descriptor={item}
          snapshot={view.data}
          fallback={fallback}
          props={{
            call: { id: item.id, name: "", input: {} },
            state: "done",
            title: view.title,
            locale: i18n.language.startsWith("zh") ? "zh" : "en",
            open,
            onOpenChange: setOpen,
            busy,
            error,
            act,
          }}
        />
      ) : (
        fallback
      )}
      {!item.hostRenderer && error && <p role="alert">{error}</p>}
    </div>
  );
}
