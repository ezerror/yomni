import { usePluginUi, useMountedUiSlot } from "./PluginUiProvider";
import { useEffect, useState } from "react";
import "./plugin-ui.css";
import { HostPanelRenderer } from "./HostPanelRenderer";
import { useTranslation } from "react-i18next";

export function PluginHeaderSlot(): React.JSX.Element | null {
  const { sessionId, projectId, actions, revisions } = usePluginUi();
  const { i18n } = useTranslation();
  const descriptors = useMountedUiSlot("yomni.app-conversations.header");
  const [binding, setBinding] = useState({ scope: "", path: "" });
  const scope = JSON.stringify([projectId, sessionId]);
  useEffect(() => {
    let alive = true;
    const update = async () => {
      const result = await actions.resolveWorkspace(projectId, sessionId);
      if (alive) setBinding({ scope, path: result.path ?? "" });
    };
    void update().catch(() => {});
    return () => {
      alive = false;
    };
  }, [scope, actions, revisions]);
  if (!sessionId || binding.scope !== scope) return null;
  return (
    <div className="plugin-header-slot">
      {descriptors
        .filter((item) => item.hostRenderer)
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
