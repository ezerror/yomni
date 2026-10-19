import { usePanels } from "./PanelProvider";
import { type DockNode, type DockRegion } from "./dock-layout";
import { Pane } from "./DockPane";

export function DockTreeView({
  node,
  region,
  expanded,
  onExpand,
  topRow = true,
}: {
  node: DockNode;
  region: DockRegion;
  expanded: boolean;
  onExpand: () => void;
  topRow?: boolean;
}) {
  const panels = usePanels();
  if (node.kind === "pane")
    return (
      <Pane
        id={node.id}
        region={region}
        expanded={expanded}
        onExpand={onExpand}
        compactHeader={region === "bottom" || !topRow}
      />
    );
  const horizontal = node.axis === "horizontal";
  return (
    <div className="panel-split" data-axis={node.axis}>
      <div
        className="panel-split-child"
        style={{ flexBasis: `${node.ratio * 100}%` }}
      >
        <DockTreeView
          node={node.first}
          topRow={topRow}
          region={region}
          expanded={expanded}
          onExpand={onExpand}
        />
      </div>
      <div
        className="panel-split-handle"
        role="separator"
        tabIndex={0}
        aria-label={horizontal ? "调整左右面板" : "调整上下面板"}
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
            panels.resizeSplit(node.id, node.ratio + direction);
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
            panels.resizeSplit(node.id, ratio);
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
        style={{ flexBasis: `${(1 - node.ratio) * 100}%` }}
      >
        <DockTreeView
          node={node.second}
          topRow={topRow && horizontal}
          region={region}
          expanded={expanded}
          onExpand={onExpand}
        />
      </div>
    </div>
  );
}
