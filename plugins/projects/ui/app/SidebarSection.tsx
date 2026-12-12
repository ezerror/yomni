import { useRef, useState, type ReactNode } from "react";
import { SidebarDropIndicator } from "./SidebarDropIndicator";
import {
  insertSidebarEntry,
  sidebarDropEdge,
  type SidebarDropEdge,
} from "./sidebar-drag";
import {
  updateOrganization,
  useSidebarOrganization,
} from "./sidebar-organization";

export const sidebarProjectDragType = "application/x-yomni-project";
const sectionDragType = "application/x-yomni-section";

export function SidebarSection({
  id,
  children,
  acceptsProjects = false,
}: {
  id: string;
  children: ReactNode;
  acceptsProjects?: boolean;
}): React.JSX.Element {
  const organization = useSidebarOrganization();
  const fromHeading = useRef(false);
  const [drop, setDrop] = useState<SidebarDropEdge | "inside" | null>(null);
  return (
    <div
      className={`sidebar-section${drop === "inside" ? " sidebar-drop-inside" : ""}`}
      data-sidebar-section={id}
      style={{ order: organization.sectionOrder.indexOf(id) }}
      draggable
      onPointerDownCapture={(event) => {
        fromHeading.current =
          event.target instanceof Element &&
          !!event.target.closest(
            ".yomni-animated-sidebar-group-heading, .conversation-list-tools",
          ) &&
          !event.target.closest(".yomni-menu-trigger, input");
      }}
      onDragStart={(event) => {
        if (event.target !== event.currentTarget) return;
        if (!fromHeading.current) {
          event.preventDefault();
          return;
        }
        event.stopPropagation();
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(sectionDragType, id);
      }}
      onDragOver={(event) => {
        const section = event.dataTransfer.types.includes(sectionDragType);
        const project =
          acceptsProjects &&
          event.dataTransfer.types.includes(sidebarProjectDragType);
        if (!section && !project) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        setDrop(
          section
            ? sidebarDropEdge(
                event.clientY,
                event.currentTarget.getBoundingClientRect(),
              )
            : "inside",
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
        setDrop(null);
        const section = event.dataTransfer.getData(sectionDragType);
        const project = event.dataTransfer.getData(sidebarProjectDragType);
        if (section) {
          event.preventDefault();
          event.stopPropagation();
          const edge = sidebarDropEdge(
            event.clientY,
            event.currentTarget.getBoundingClientRect(),
          );
          updateOrganization((state) => ({
            ...state,
            sectionOrder: insertSidebarEntry(
              state.sectionOrder.includes(id)
                ? state.sectionOrder
                : [id, ...state.sectionOrder],
              section,
              id,
              edge,
            ),
          }));
        } else if (project && acceptsProjects) {
          event.preventDefault();
          event.stopPropagation();
          updateOrganization((state) => {
            const projectSections = { ...state.projectSections };
            if (id === "projects") delete projectSections[project];
            else projectSections[project] = id;
            return { ...state, projectSections };
          });
        }
      }}
    >
      {drop && drop !== "inside" && <SidebarDropIndicator edge={drop} />}
      {children}
    </div>
  );
}
