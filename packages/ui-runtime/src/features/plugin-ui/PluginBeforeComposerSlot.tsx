import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginUiDescriptor } from "@yomni/contracts";
import { OverflowActionBar } from "@yomni/ui/chat";
import { useActionBarLabels, useSlotOwnerNames } from "../../action-bar-labels";
import { usePluginUi, useMountedUiSlot } from "./PluginUiProvider";
import { usePluginView } from "./usePluginView";
import { PluginView } from "./PluginView";
import { HostToolRenderer } from "./HostToolRenderer";

/** Session-scoped inline plugin surfaces above the native chat input. */
export function PluginBeforeComposerSlot() {
  const { projectId, sessionId } = usePluginUi();
  const inlineLabels = useActionBarLabels("inline");
  const floatingLabels = useActionBarLabels("floating");
  const items = useMountedUiSlot("yomni.composer.before-input", {
    active: !!sessionId,
  });
  const names = useSlotOwnerNames(items, projectId, sessionId);
  if (!sessionId) return null;
  const floating = items.filter(
    (item) => item.beforeComposerLayout === "floating",
  );
  const inline = items.filter((item) => item.beforeComposerLayout !== "floating");
  const render = (descriptors: readonly PluginUiDescriptor[]) =>
    descriptors.map((item) => ({
      id: item.id,
      label: names.get(item.owner),
      children: <InlineItem key={`${sessionId}:${item.id}`} item={item} />,
    }));
  return (
    <div className="plugin-before-composer">
      <OverflowActionBar
        className="plugin-before-composer-card-slot"
        labels={inlineLabels}
        stackLimit={2}
        placement="above-end"
        preferenceKey="yomni.slot-layout.composer-before-input.v1"
        editorGroup={{ title: inlineLabels.edit, order: 0 }}
        items={render(inline)}
      />
      <OverflowActionBar
        className="plugin-before-composer-floating-row"
        labels={floatingLabels}
        widthBudget={280}
        placement="above-end"
        preferenceKey="yomni.slot-layout.composer-floating.v1"
        editorGroup={{ title: floatingLabels.edit, order: 1 }}
        items={render(floating)}
      />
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
