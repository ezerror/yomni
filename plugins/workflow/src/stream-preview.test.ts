import { describe, expect, it } from "vitest";
import type { ToolContext } from "@anypal/contracts";
import { StreamingWorkflowPreview } from "./stream-preview";

const context = {
  sessionId: "session",
  runId: "run",
  toolCallId: "call",
  signal: new AbortController().signal,
} as ToolContext;

describe("streaming workflow preview", () => {
  it("preserves the explicit manual trigger and selected agent reference", () => {
    const preview = new StreamingWorkflowPreview();
    expect(
      preview.accept(
        '{"nodes":[{"id":"manual","label":"Manual trigger","kind":"trigger","trigger":{"type":"manual"}},{"id":"work","label":"Work","executor":{"source":"example.agents","id":"writer"},"reasoningEffort":"max","dependsOn":[{"source":"manual"}]}',
        context,
      )?.data?.workflowGraph,
    ).toMatchObject({
      nodes: [
        { kind: "trigger", trigger: { type: "manual" } },
        {
          executor: { source: "example.agents", id: "writer" },
          reasoningEffort: "max",
        },
      ],
      edges: [{ source: "manual", target: "work" }],
    });
  });
  it("reveals complete nodes and edges without admitting unfinished JSON", () => {
    const preview = new StreamingWorkflowPreview();
    expect(
      preview.accept(
        '{"title":"Demo","nodes":[{"id":"a","label":"Check","kind":"script","script":{"executable":"npm","args":["test"]}}',
        context,
      )?.data?.workflowGraph,
    ).toMatchObject({ nodes: [{ id: "a", kind: "script" }], edges: [] });
    expect(
      preview.accept(
        ',{"id":"b","label":"Decide","kind":"condition","condition":{"field":"exitCode","operator":"equals","value":"0"}}],"edges":[{"source":"a","target":"b"}',
        context,
      )?.data?.workflowGraph,
    ).toMatchObject({
      nodes: [{ id: "a" }, { id: "b", kind: "condition" }],
      edges: [{ source: "a", target: "b" }],
    });
  });

  it("keeps simultaneous calls separate and clears abandoned previews", () => {
    const preview = new StreamingWorkflowPreview();
    expect(
      preview.accept('{"nodes":[{"id":"a","label":"A"}', context)?.data
        ?.workflowGraph,
    ).toMatchObject({ nodes: [{ id: "a" }] });
    expect(
      preview.accept('{"nodes":[{"id":"b","label":"B"}', {
        ...context,
        toolCallId: "other",
      })?.data?.workflowGraph,
    ).toMatchObject({ nodes: [{ id: "b" }] });
    preview.clear(context);
    expect(
      preview.accept('{"nodes":[{"id":"c","label":"C"}', context)?.data
        ?.workflowGraph,
    ).toMatchObject({ nodes: [{ id: "c" }] });
  });

  it("shows a link as soon as a dependent node is complete", () => {
    const preview = new StreamingWorkflowPreview();
    const graph = preview.accept(
      '{"nodes":[{"id":"a","label":"Check"},{"id":"b","label":"Build","dependsOn":[{"source":"a"}]}',
      context,
    )?.data?.workflowGraph;
    expect(graph).toMatchObject({
      nodes: [{ id: "a" }, { id: "b" }],
      edges: [{ source: "a", target: "b" }],
    });
  });

  it("shows ordered condition cases and their branch links while generating", () => {
    const preview = new StreamingWorkflowPreview();
    const graph = preview.accept(
      '{"nodes":[{"id":"a","label":"Check","kind":"script","script":{"executable":"npm","args":["test"]}},{"id":"b","label":"Route","kind":"condition","condition":{"cases":[{"id":"case-1","field":"output","operator":"contains","value":"OK"},{"id":"case-2","field":"output","operator":"contains","value":"WARN"}]},"dependsOn":[{"source":"a"}]},{"id":"c","label":"Next","prompt":"Report","dependsOn":[{"source":"b","when":"case-2"},{"source":"b","when":"else"}]}',
      context,
    )?.data?.workflowGraph;
    expect(graph).toMatchObject({
      nodes: [
        { id: "a" },
        { id: "b", condition: { cases: [{ id: "case-1" }, { id: "case-2" }] } },
        { id: "c" },
      ],
      edges: [
        { source: "a", target: "b" },
        { source: "b", target: "c", when: "case-2" },
        { source: "b", target: "c", when: "else" },
      ],
    });
  });
});
