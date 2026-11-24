import { usePluginUi, useMountedUiSlot } from "./PluginUiProvider";
import { useEffect, useState } from "react";
import "./plugin-ui.css";
import { HostPanelRenderer } from "./HostPanelRenderer";
import { useTranslation } from "react-i18next";
import { OverflowActionBar } from "@yomni/ui/chat";
import { useActionBarLabels } from "../../action-bar-labels";

export function PluginHeaderSlot(): React.JSX.Element | null {
  const { sessionId, projectId, actions, revisions } = usePluginUi();
  const { i18n } = useTranslation();
  const labels = useActionBarLabels();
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
    <OverflowActionBar
      className="plugin-header-slot"
      labels={labels}
      widthBudget={200}
      items={descriptors
        .filter((item) => item.hostRenderer)
        .map((item) => ({
          id: item.id,
          children: (
            <HostPanelRenderer
              key={`${scope}:${binding.path}:${item.id}`}
              owner={item.owner}
              request={{ id: item.id, sessionId, locale: i18n.language }}
            />
          ),
        }))}
    />
  );
}
