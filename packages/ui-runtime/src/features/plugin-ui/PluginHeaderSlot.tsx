import { usePluginUi, useMountedUiSlot } from "./PluginUiProvider";
import { useEffect, useState } from "react";
import "./plugin-ui.css";
import { HostPanelRenderer } from "./HostPanelRenderer";
import { useTranslation } from "react-i18next";
import { OverflowActionBar } from "@yomni/ui/chat";
import { useActionBarLabels, useSlotOwnerNames } from "../../action-bar-labels";

export function PluginHeaderSlot({ workMode = "coding" }: { workMode?: import("@yomni/contracts").ConversationWorkMode | undefined } = {}): React.JSX.Element | null {
  const { sessionId, projectId, actions, revisions } = usePluginUi();
  const { i18n } = useTranslation();
  const labels = useActionBarLabels("header");
  const descriptors = useMountedUiSlot("yomni.app-conversations.header");
  const names = useSlotOwnerNames(descriptors, projectId, sessionId);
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
      preferenceKey="yomni.slot-layout.conversation-header.v1"
      widthBudget={200}
      items={descriptors
        .filter((item) => item.hostRenderer && (!item.workModes || item.workModes.includes(workMode)))
        .map((item) => ({
          id: item.id,
          label: names.get(item.owner),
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
