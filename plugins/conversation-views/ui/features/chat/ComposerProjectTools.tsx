import { useState } from "react";
import { useTranslation } from "react-i18next";
import { localizeMetadata } from "@yomni/contracts";
import { WorkspaceShortcuts } from "@yomni/ui";
import { panelIcon, usePanels, useUiSlotDirectory } from "@yomni/ui-runtime";

export function ComposerProjectTools({
  preferenceKey,
}: {
  preferenceKey: string;
}) {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const panels = usePanels();
  const entries = useUiSlotDirectory("yomni.app-conversations.panels").filter(
    (item) => item.launcher && !item.stageId,
  );
  const [order, setOrder] = useState<string[] | undefined>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(preferenceKey) ?? "null");
      if (Array.isArray(stored) && stored.every((id) => typeof id === "string"))
        return stored;
    } catch {
      /* Use the current panel catalog until a preference is saved. */
    }
    return undefined;
  });
  const pinned =
    order ??
    entries
      .filter(
        (item) => !item.requiredPermissions?.includes("yomni.desktop.windows"),
      )
      .slice(0, 2)
      .map((item) => item.id);
  return (
    <WorkspaceShortcuts
      label={zh ? "插件工具" : "Plugin tools"}
      customize={zh ? "固定到输入框" : "Pin to composer"}
      pinned={pinned}
      onPin={(id) => {
        const next = pinned.includes(id)
          ? pinned.filter((key) => key !== id)
          : [id, ...pinned].slice(0, 5);
        setOrder(next);
        try {
          localStorage.setItem(preferenceKey, JSON.stringify(next));
        } catch {
          /* Keep the selection for this editor. */
        }
      }}
      items={entries.map((item) => {
        const launcher = item.launcher!;
        const label = localizeMetadata(launcher, i18n.language).title;
        return {
          id: item.id,
          label,
          icon: panelIcon(launcher.icon),
          tone: launcher.icon,
          image: launcher.image,
          run: () =>
            panels.open(
              item.id,
              label,
              launcher.multiple
                ? JSON.stringify({ instanceKey: crypto.randomUUID() })
                : undefined,
            ),
        };
      })}
    />
  );
}
