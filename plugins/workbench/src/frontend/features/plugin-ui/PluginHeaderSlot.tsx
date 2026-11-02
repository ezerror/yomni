import { conversationWorkspace } from "../../app/conversation-workspace";
import { workbenchServices } from "../../services";
import { usePluginUi } from "./PluginUiProvider";
import { useEffect, useState } from "react";
import "./plugin-ui.css";
import { HostPanelRenderer } from "./HostPanelRenderer";
import { useTranslation } from "react-i18next";

export function PluginHeaderSlot(): React.JSX.Element | null {
  const { descriptors, sessionId, projectId } = usePluginUi();
  const { i18n } = useTranslation();
  const [binding, setBinding] = useState({ scope: "", path: "" });
  const scope = JSON.stringify([projectId, sessionId]);
  useEffect(() => {
    let alive = true;
    const update = async () => {
      const result = await conversationWorkspace(projectId, sessionId);
      if (alive) setBinding({ scope, path: result.path ?? "" });
    };
    void update().catch(() => {});
    const stop = workbenchServices().conversations.onChanged((change) => {
      if (change.sessionId === sessionId) void update().catch(() => {});
    });
    return () => {
      alive = false;
      stop();
    };
  }, [scope]);
  if (!sessionId || binding.scope !== scope) return null;
  return (
    <div className="plugin-header-slot">
      {descriptors
        .filter(
          (item) =>
            item.slot === "pal.conversation.header" && item.hostRenderer,
        )
        .map((item) => (
          <HostPanelRenderer
            key={`${scope}:${binding.path}:${item.id}`}
            owner={item.owner}
            request={{ id: item.id, sessionId, locale: i18n.language }}
          />
        ))}
    </div>
  );
}
