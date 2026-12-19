import { usePluginUi, useMountedUiSlot } from "./PluginUiProvider";
import { useEffect, useMemo, useState } from "react";
import { HeaderWorkspace, workspaceObserver } from "./header-workspace";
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
  const [generation, setGeneration] = useState(0);
  const scope = JSON.stringify([projectId, sessionId]);
  // Receiving descriptors is not a workspace change. Only include owners
  // that have actually published an invalidation.
  const revision = JSON.stringify([revisions["*"], ...descriptors
    .filter(item => revisions[item.owner] !== undefined)
    .map(item => [item.owner, revisions[item.owner]])]);
  // Opening a panel already resolves its workspace. Start a new read only
  // for an invalidation after that binding, even if admission is still pending.
  const binding = useMemo(() => ({
    actions,
    revision,
    observe: workspaceObserver(() => setGeneration(value => value + 1)),
  }), [scope, generation]);
  useEffect(() => {
    if (!sessionId || (revision === binding.revision && actions === binding.actions)) return;
    let alive = true;
    void actions.resolveWorkspace(projectId, sessionId).then((result) => {
      if (alive) binding.observe(result.path);
    }).catch(() => {});
    return () => { alive = false; };
  }, [binding, actions, revision, projectId, sessionId]);
  if (!sessionId) return null;
  return (
    <OverflowActionBar
      className="plugin-header-slot"
      labels={labels}
      preferenceKey="yomni.slot-layout.conversation-header.v1"
      widthBudget={200}
      items={descriptors
        .filter((item) => item.hostRenderer && (!item.workModes || item.workModes.includes(workMode)))
        .map((item) => {
          const request = { id: item.id, sessionId, locale: i18n.language };
          return {
            id: item.id,
            label: names.get(item.owner),
            children: (
              <HeaderWorkspace.Provider
                key={`${scope}:${generation}:${item.id}`}
                value={{ request, observe: binding.observe }}
              >
                <HostPanelRenderer owner={item.owner} request={request} />
              </HeaderWorkspace.Provider>
            ),
          };
        })}
    />
  );
}
