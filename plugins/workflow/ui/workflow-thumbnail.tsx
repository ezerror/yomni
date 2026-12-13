import React from "react";
import type { WorkflowGraph } from "../src/graph";
import type { FlowRecord } from "../src/store";

// Use the saved canvas positions, including branches and manually arranged nodes.
// Limit the scale for short two-step flows so their nodes stay visually connected.
export function WorkflowThumbnail({
  graph,
  states,
}: {
  graph: WorkflowGraph;
  states?: FlowRecord["nodes"];
}) {
  if (!graph.nodes.length) return null;
  const xs = graph.nodes.map(({ position }) => position.x);
  const ys = graph.nodes.map(({ position }) => position.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const width = Math.max(...xs) - left;
  const height = Math.max(...ys) - top;
  const glyphScale = Math.min(1, 5 / new Set(xs).size, 3 / new Set(ys).size);
  const points = new Map(
    graph.nodes.map(({ id, kind, position }) => [
      id,
      {
        x: 48 + ((position.x - left - width / 2) * 64) / Math.max(width, 520),
        y: 25 + ((position.y - top - height / 2) * 28) / Math.max(height, 180),
        kind,
      },
    ]),
  );
  return (
    <svg viewBox="0 0 96 50" className="yomni-wf-thumbnail" aria-hidden="true">
      {graph.edges.map(({ source, target }, index) => {
        const a = points.get(source);
        const b = points.get(target);
        if (!a || !b) return null;
        const mid = (a.x + b.x) / 2;
        return (
          <path
            key={index}
            d={`M${a.x},${a.y} C${mid},${a.y} ${mid},${b.y} ${b.x},${b.y}`}
          />
        );
      })}
      {Array.from(points, ([id, { x, y, kind }]) => (
        <g
          key={id}
          transform={`translate(${x} ${y}) scale(${glyphScale})`}
          data-state={states?.[id]?.status}
        >
          {kind === "trigger" ? (
            <circle r="4.5" />
          ) : kind === "condition" ? (
            <rect
              x="-4"
              y="-4"
              width="8"
              height="8"
              rx="1.5"
              transform="rotate(45)"
            />
          ) : (
            <rect x="-6" y="-4" width="12" height="8" rx="2" />
          )}
        </g>
      ))}
    </svg>
  );
}
