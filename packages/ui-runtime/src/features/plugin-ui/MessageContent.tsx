import { useTranslation } from "react-i18next";
import { usePluginUi } from "./PluginUiProvider";
import { HostPanelRenderer } from "./HostPanelRenderer";

export function MessageContent({
  tag,
  resource,
}: {
  tag: string;
  resource: string;
}) {
  const { descriptors, projectId, sessionId } = usePluginUi({ select: "binding" });
  const { i18n } = useTranslation();
  const descriptor = descriptors.find(
    (item) =>
      item.contentDirective === tag &&
      item.messagePresentation &&
      item.hostRenderer,
  );
  if (!descriptor)
    return (
      <div role="status">
        {i18n.language.startsWith("zh")
          ? "此内容的插件未启用或尚未安装。"
          : "The plugin for this content is disabled or not installed."}
      </div>
    );
  return (
    <HostPanelRenderer
      owner={descriptor.owner}
      messageRenderer={descriptor.messageRenderer}
      request={{
        id: descriptor.id,
        projectId,
        sessionId,
        locale: i18n.language,
        presentation: "message",
        resource,
      }}
    />
  );
}
