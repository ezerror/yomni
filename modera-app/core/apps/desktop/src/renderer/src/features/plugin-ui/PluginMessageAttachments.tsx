import {
  currentContributionId,
  currentPluginId,
  type PluginMessageAttachment,
} from "@modera/contracts";
import { useTranslation } from "react-i18next";
import { HostPanelRenderer } from "./HostPanelRenderer";
import { usePluginUi } from "./PluginUiProvider";

/** Host owns placement and lifetime; the provider owns every visible element. */
export function PluginMessageAttachments({
  items,
}: {
  items: readonly PluginMessageAttachment[];
}) {
  const { descriptors, projectId, sessionId } = usePluginUi();
  const { i18n } = useTranslation();
  if (!projectId || !sessionId) return null;
  const seen = new Set<string>();
  return items.map((item) => {
    const id = currentContributionId(item.id);
    const owner = currentPluginId(item.owner);
    const descriptor = descriptors.find(
      (entry) =>
        entry.id === id &&
        entry.owner === owner &&
        entry.slot === "panel" &&
        entry.hostRenderer &&
        entry.messagePresentation,
    );
    const key = JSON.stringify([
      projectId,
      sessionId,
      owner,
      id,
      item.resource,
    ]);
    if (!descriptor || seen.has(key)) return null;
    seen.add(key);
    return (
      <HostPanelRenderer
        key={key}
        owner={owner}
        errorFallback={
          i18n.language.startsWith("zh")
            ? "插件内容暂时不可用。"
            : "Plugin content is unavailable."
        }
        request={{
          id,
          projectId,
          sessionId,
          locale: i18n.language,
          resource: item.resource,
          presentation: "message",
        }}
      />
    );
  });
}
