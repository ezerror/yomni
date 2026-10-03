import { expect, test } from "vitest";
import { compileGraph, staleNodes, validateGraph } from "../src/graph";
import { node, edge, document } from "./fixtures";

test("solid inputs are topologically ordered and deduplicated; position and collapse never affect context", () => {
  const graph = { nodes: [node("a"), node("b"), node("c"), node("d", { answer: "" })], edges: [edge("a", "b"), edge("a", "c"), edge("b", "d", { order: 1 }), edge("c", "d", { order: 2 })] };
  const before = compileGraph(graph, "d");
  expect(before.context.sources.map(source => source.id)).toEqual(["a", "b", "c"]);
  graph.nodes.forEach(item => { item.position = { x: 400, y: -12 }; item.collapsed = true; });
  expect(compileGraph(graph, "d")).toEqual(before);
  graph.edges.find(item => item.source === "c" && item.target === "d")!.excluded = true;
  expect(compileGraph(graph, "d").context.sources.map(source => source.id)).toEqual(["a", "b"]);
  graph.edges = graph.edges.filter(item => item.source !== "b" || item.target !== "d");
  expect(compileGraph(graph, "d").context.sources).toEqual([]);
});

test("reference depth is explicit, one-hop references do not recursively import other references", () => {
  const graph = { nodes: [node("a"), node("b"), node("c"), node("d"), node("note", { kind: "note", body: "Evidence" })], edges: [edge("a", "b"), edge("b", "d", { kind: "reference" }), edge("c", "b", { kind: "reference" }), edge("note", "d")] };
  expect(compileGraph(graph, "d").context.sources.map(source => source.id)).toEqual(["note", "b"]);
  graph.edges[1]!.depth = "full";
  expect(compileGraph(graph, "d").context.sources.map(source => source.id)).toEqual(["note", "a", "b"]);
  expect(compileGraph(graph, "d").context.sources.every(source => source.id !== "c")).toBe(true);
  graph.nodes[4]!.excluded = true;
  expect(compileGraph(graph, "d").context.sources.map(source => source.id)).toEqual(["a", "b"]);
});

test("cycles, dangling endpoints, duplicates and source authority cannot enter the graph", () => {
  for (const graph of [
    { nodes: [node("a"), node("b")], edges: [edge("a", "b"), edge("b", "a")] },
    { nodes: [node("a")], edges: [edge("a", "missing")] },
    { nodes: [node("a"), node("a")], edges: [] },
    { nodes: [{ ...node("a"), kind: "system" }], edges: [] },
  ]) expect(() => validateGraph(graph)).toThrow();
});

test("changing a selected source marks generated descendants stale without rewriting answers", () => {
  const graph = document({ nodes: [node("a"), node("b")], edges: [edge("a", "b")] });
  graph.nodes[1]!.generatedHash = compileGraph(graph, "b").hash;
  expect(staleNodes(graph)).toEqual([]);
  graph.nodes[0]!.answer = "New evidence";
  expect(staleNodes(graph)).toEqual(["b"]);
  expect(graph.nodes[1]!.answer).toBe("Answer b");
});

test("truncated answers and missing target attachments never silently become complete model input", () => {
  const graph = { nodes: [node("a", { answerTruncated: true }), node("b")], edges: [edge("a", "b")] };
  expect(compileGraph(graph, "b").warnings).toContain("Answer truncated: a; regenerate or select a complete excerpt");
  graph.nodes[1]!.origin = { sessionId: "history", messageIds: ["message"], revision: "v1", missingAttachments: ["paper.pdf"] };
  expect(compileGraph(graph, "b").warnings).toContain("Attachment content unavailable: b");
  graph.nodes[0]!.excluded = true;
  expect(compileGraph(graph, "b").warnings).not.toContain("Answer truncated: a; regenerate or select a complete excerpt");
});
