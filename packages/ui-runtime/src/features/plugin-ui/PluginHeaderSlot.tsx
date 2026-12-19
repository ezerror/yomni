import { usePluginUi, useMountedUiSlot } from "./PluginUiProvider";
import { useEffect, useRef, useState } from "react";
import "./plugin-ui.css";
import { HostPanelRenderer } from "./HostPanelRenderer";
import { useTranslation } from "react-i18next";
import { OverflowActionBar } from "@yomni/ui/chat";
import { useActionBarLabels, useSlotOwnerNames } from "../../action-bar-labels";

export function PluginHeaderSlot({ workMode = "coding" }: { workMode?: import("@yomni/contracts").ConversationWorkMode | undefined } = {}): React.JSX.Element | null {
  const { sessionId, projectId, actions, revisions } = usePluginUi({ select: "updates" });
  const { i18n } = useTranslation();
  const labels = useActionBarLabels("header");
  const descriptors = useMountedUiSlot("yomni.app-conversations.header");
  const names = useSlotOwnerNames(descriptors, projectId, sessionId);
  const binding = useRef<{ scope: string; path: string } | undefined>(undefined);
  const [generation, setGeneration] = useState(0);
  const scope = JSON.stringify([projectId, sessionId]);
  // Receiving descriptors is not a workspace change. Only include owners
  // that have actually published an invalidation.
  const revision = JSON.stringify([revisions["*"], ...descriptors
    .filter(item => revisions[item.owner] !== undefined)
    .map(item => [item.owner, revisions[item.owner]])]);
  useEffect(() => {
    if (binding.current?.scope !== scope) binding.current = undefined;
    if (!sessionId) return;
    let alive = true;
    const update = async () => {
      const result = await actions.resolveWorkspace(projectId, sessionId);
      if (!alive) return;
      const path = result.path ?? "";
      const previous = binding.current;
      binding.current = { scope, path };
      if (previous && previous.path !== path) setGeneration(value => value + 1);
    };
    void update().catch(() => {});
    return () => {
      alive = false;
    };
  }, [scope, actions, revision]);
  // The host resolves the actual workspace when opening the panel. Only
  // a later path change requires a remount.
  if (!sessionId) return null;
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
              key={`${scope}:${generation}:${item.id}`}
              owner={item.owner}
              request={{ id: item.id, sessionId, locale: i18n.language }}
            />
          ),
        }))}
    />
  );
}
