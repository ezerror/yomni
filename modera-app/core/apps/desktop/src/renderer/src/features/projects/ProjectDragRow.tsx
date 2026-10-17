import { useState, type ReactNode } from "react";
import { sidebarProjectDragType } from "../../app/SidebarSection";
import { SidebarDropIndicator } from "../../app/SidebarDropIndicator";
import { projectDropIntent } from "../../app/sidebar-drag";
import {
  moveProject,
  updateOrganization,
} from "../../app/sidebar-organization";

export function ProjectDragRow({
  id,
  projectIds,
  onGroup,
  children,
}: {
  id: string;
  projectIds: readonly string[];
  onGroup: (source: string, target: string) => void;
  children: ReactNode;
}): React.JSX.Element {
  const [drop, setDrop] = useState<"before" | "after" | "group" | null>(null);
  return (
    <div
      className={`project-drag-row${drop === "group" ? " sidebar-drop-inside" : ""}`}
      draggable
      onDragStart={(event) => {
        if (event.target instanceof Element && event.target.closest("input")) {
          event.preventDefault();
          return;
        }
        event.stopPropagation();
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(sidebarProjectDragType, id);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(sidebarProjectDragType)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        setDrop(
          projectDropIntent(
            event.clientY,
            event.currentTarget.getBoundingClientRect(),
          ),
        );
      }}
      onDragLeave={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          setDrop(null);
      }}
      onDragEnd={() => setDrop(null)}
      onDrop={(event) => {
        const source = event.dataTransfer.getData(sidebarProjectDragType);
        setDrop(null);
        if (!source) return;
        event.preventDefault();
        event.stopPropagation();
        if (source === id || !projectIds.includes(source)) return;
        const intent = projectDropIntent(
          event.clientY,
          event.currentTarget.getBoundingClientRect(),
        );
        if (intent === "group") onGroup(source, id);
        else
          updateOrganization((state) =>
            moveProject(state, projectIds, source, id, intent),
          );
      }}
    >
      {drop && drop !== "group" && <SidebarDropIndicator edge={drop} />}
      {children}
    </div>
  );
}
