import type { PluginUiDescriptor } from "@yomni/contracts";
import { OverflowActionBar } from "@yomni/ui/chat";
import { useActionBarLabels, useSlotOwnerNames } from "../../action-bar-labels";
import { usePluginUi, useMountedUiSlot } from "./PluginUiProvider";
import { ComposerContribution } from "./ComposerContribution";

/** Session-scoped inline plugin surfaces above the native chat input. */
export function PluginBeforeComposerSlot({ workMode = "coding" }: { workMode?: import("@yomni/contracts").ConversationWorkMode | undefined } = {}) {
  const { projectId, sessionId } = usePluginUi();
  const inlineLabels = useActionBarLabels("inline");
  const floatingLabels = useActionBarLabels("floating");
  const descriptors = useMountedUiSlot("yomni.composer.before-input", {
    active: !!sessionId,
  });
  const items = descriptors.filter(item => !item.workModes || item.workModes.includes(workMode));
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
      children: (
        <ComposerContribution
          key={`${sessionId}:${item.id}`}
          item={item}
          className={
            item.beforeComposerLayout === "floating"
              ? "plugin-before-composer-floating-item"
              : "plugin-before-composer-inline-item"
          }
        />
      ),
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
