import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { WorkflowGraph, WorkflowNode } from "../src/graph";
import { WorkflowThumbnail } from "./workflow-thumbnail";

const step = (
  id: string,
  kind: WorkflowNode["kind"],
  x: number,
  y: number,
): WorkflowNode => ({
  id,
  kind,
  label: "Private task",
  prompt: "Private instruction",
  description: "",
  position: { x, y },
});
const link = (source: string, target: string) => ({
  source,
  target,
  delayMs: 0,
});

describe("Workflow thumbnail", () => {
  it("shows a graph's actual branches and node outcomes without exposing task content", () => {
    const graph: WorkflowGraph = {
      title: "Private workflow",
      nodes: [
        step("start", "trigger", -300, 0),
        step("choice", "condition", 0, 0),
        step("a", "agent", 300, -200),
        step("b", "script", 300, 200),
      ],
      edges: [
        link("start", "choice"),
        link("choice", "a"),
        link("choice", "b"),
      ],
    };
    const markup = renderToStaticMarkup(
      <WorkflowThumbnail
        graph={graph}
        states={{
          a: { status: "skipped" },
          b: { status: "failed", error: "Private error" },
        }}
      />,
    );
    expect(markup.match(/<path /g)).toHaveLength(3);
    expect(markup.match(/<g /g)).toHaveLength(4);
    expect(markup).toContain('data-state="failed"');
    expect(markup).toContain('data-state="skipped"');
    expect(markup).not.toContain("Private");
    const shifted = {
      ...graph,
      nodes: graph.nodes.map(({ position, ...node }) => ({
        ...node,
        position: { x: position.x + 710, y: position.y - 358 },
      })),
    };
    expect(renderToStaticMarkup(<WorkflowThumbnail graph={shifted} />)).toBe(
      renderToStaticMarkup(<WorkflowThumbnail graph={graph} />),
    );
  });

  it("keeps a single row finite and ignores dangling links", () => {
    const markup = renderToStaticMarkup(
      <WorkflowThumbnail
        graph={{
          title: "",
          nodes: [step("a", "trigger", 0, 0), step("b", "agent", 320, 0)],
          edges: [link("a", "b"), link("a", "missing")],
        }}
      />,
    );
    expect(markup).not.toMatch(/NaN|Infinity/);
    expect(markup.match(/<path /g)).toHaveLength(1);
  });
});
