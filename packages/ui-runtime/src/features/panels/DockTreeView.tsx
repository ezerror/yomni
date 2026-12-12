import { usePanels } from "./PanelProvider";
import { useTranslation } from "react-i18next";
import {
  paneIds,
  visibleExpandedPane,
  type DockNode,
  type DockRegion,
} from "./dock-layout";
import { Pane } from "./DockPane";

export function DockTreeView({
  node,
  region,
  topRow = true,
}: {
  node: DockNode;
  region: DockRegion;
  topRow?: boolean;
}) {
  const panels = usePanels();
  const expandedPane = visibleExpandedPane(panels.layout);
  if (node.kind === "pane")
    return (
      <Pane
        id={node.id}
        region={region}
        expanded={expandedPane === node.id}
        onExpand={() => {
          if (region === "right" && panels.rightNarrowExpanded) {
            panels.toggleRegion("right");
            return;
          }
          panels.geometry({
            expandedPane: expandedPane === node.id ? null : node.id,
            expandedRegion: null,
          });
        }}
        compactHeader={region === "bottom" || !topRow}
      />
    );
  return (
    <PanelSplit
      node={node}
      expandedPane={expandedPane}
      resize={panels.resizeSplit}
      first={<DockTreeView node={node.first} topRow={topRow} region={region} />}
      second={
        <DockTreeView
          node={node.second}
          topRow={topRow && node.axis === "horizontal"}
          region={region}
        />
      }
    />
  );
}

export function PanelSplit({
  node,
  expandedPane,
  resize,
  first,
  second,
}: {
  node: Extract<DockNode, { kind: "split" }>;
  expandedPane?: string | null;
  resize: (id: string, ratio: number) => void;
  first: React.ReactNode;
  second: React.ReactNode;
}) {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const horizontal = node.axis === "horizontal";
  return (
    <div className="panel-split" data-axis={node.axis}>
      <div
        className="panel-split-child"
        style={{
          flexBasis: expandedPane ? "100%" : `${node.ratio * 100}%`,
          display:
            expandedPane && !paneIds(node.first).includes(expandedPane)
              ? "none"
              : undefined,
        }}
      >
        {first}
      </div>
      <div
        className="panel-split-handle"
        style={{ display: expandedPane ? "none" : undefined }}
        role="separator"
        tabIndex={0}
        aria-label={horizontal
          ? (zh ? "调整左右面板" : "Resize side-by-side panels")
          : (zh ? "调整上下面板" : "Resize stacked panels")}
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        aria-valuenow={Math.round(node.ratio * 100)}
        onKeyDown={(event) => {
          const direction = horizontal
            ? event.key === "ArrowLeft"
              ? -0.05
              : event.key === "ArrowRight"
                ? 0.05
                : 0
            : event.key === "ArrowUp"
              ? -0.05
              : event.key === "ArrowDown"
                ? 0.05
                : 0;
          if (direction) {
            event.preventDefault();
            resize(node.id, node.ratio + direction);
          }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          const container = event.currentTarget.parentElement!;
          const rect = container.getBoundingClientRect();
          let ratio = node.ratio;
          container.setAttribute("data-dragging", "true");
          const update = (move: PointerEvent) => {
            ratio = Math.max(
              0.2,
              Math.min(
                0.8,
                horizontal
                  ? (move.clientX - rect.left) / rect.width
                  : (move.clientY - rect.top) / rect.height,
              ),
            );
            container.style.setProperty("--split-guide", `${ratio * 100}%`);
          };
          update(event.nativeEvent);
          const done = () => {
            resize(node.id, ratio);
            container.removeAttribute("data-dragging");
            container.style.removeProperty("--split-guide");
            window.removeEventListener("pointermove", update);
            window.removeEventListener("pointerup", done);
            window.removeEventListener("pointercancel", done);
            window.removeEventListener("blur", done);
          };
          window.addEventListener("pointermove", update);
          window.addEventListener("pointerup", done, { once: true });
          window.addEventListener("pointercancel", done, { once: true });
          window.addEventListener("blur", done, { once: true });
        }}
      />
      <div
        className="panel-split-child"
        style={{
          flexBasis: expandedPane ? "100%" : `${(1 - node.ratio) * 100}%`,
          display:
            expandedPane && !paneIds(node.second).includes(expandedPane)
              ? "none"
              : undefined,
        }}
      >
        {second}
      </div>
    </div>
  );
}
