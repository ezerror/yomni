import { expect, test } from "vitest";
import { documentView, previewView } from "../src/view";
import type { CanvasDocument } from "../src/types";
import { node } from "./fixtures";

test("large material bodies and run audits remain in storage rather than card projections", () => {
  const document: CanvasDocument = { id: "canvas", title: "Dense graph", projectId: "project", revision: 0, updatedAt: 0, roleId: "explorer", undo: [], redo: [], runs: [],
    nodes: Array.from({ length: 1000 }, (_, index) => node("n" + index, { kind: "material", body: "x".repeat(40000) })), edges: [] };
  for (let index = 0; index < 1000; index++) for (let step = 1; step <= 4 && index + step < 1000; step++) document.edges.push({ id: `${index}-${step}`, source: "n" + index, target: "n" + (index + step), kind: "reference", depth: "node", order: step, excluded: false });
  const view = documentView(document);
  expect(view.nodes).toHaveLength(1000); expect(view.edges).toHaveLength(3990);
  expect(JSON.stringify(view).length).toBeLessThan(10000000);
  let count = 0;
  const inspect = (value: unknown) => { count++; if (value && typeof value === "object") Object.values(value).forEach(inspect); };
  inspect(view);
  expect(count).toBeGreaterThan(30000); expect(count).toBeLessThan(120000);
  expect(view.nodes[0]!.body.length).toBe(1200);
  expect(document.nodes[0]!.body.length).toBe(40000);
});

test("over-budget previews visibly bound excerpts without changing the authoritative request hash", () => {
  const document: CanvasDocument = { id: "canvas", title: "Sources", projectId: "project", revision: 0, updatedAt: 0, roleId: "explorer", undo: [], redo: [], runs: [],
    nodes: [node("q"), ...Array.from({ length: 201 }, (_, index) => node("m" + index, { kind: "material", body: "x".repeat(1000) }))],
    edges: Array.from({ length: 201 }, (_, index) => ({ id: "e" + index, source: "m" + index, target: "q", kind: "reference", depth: "node", order: index, excluded: false })) };
  const preview = previewView(document, "q");
  expect(preview.context.sources).toHaveLength(200);
  expect(preview.context.sources.reduce((sum, source) => sum + source.text.length, 0)).toBe(100000);
  expect(preview.warnings).toContain("Preview excerpts are bounded; reduce the selected context before execution");
  expect(preview.hash).toBe(preview.context.revision);
});
