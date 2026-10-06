import { expect, test } from "vitest";
import { nativeContextDifferences } from "../src/native-context-differences";
import { nativeContextTopology } from "../src/native-references";
import type { NativeContextCapture } from "../src/native-context-capture";

const capture: NativeContextCapture = { draftId: "22222222-2222-4222-8222-222222222222", revision: 0, textHash: "a".repeat(64), textLength: 10, sources: [{ source: "source", kind: "node", revision: "old".padEnd(64, "a") }], roots: [{ source: "source", depth: "full", excluded: false }], topologyHash: "old-topology".padEnd(64, "a") };
const receipt = { sessionId: "generated", messageId: "question", context: capture };
test("current source content and effective topology compare independently to original generation", () => {
  const current = new Map([["source", capture.sources[0]!.revision]]), topology = new Map([["generated:question", capture.topologyHash]]);
  expect(nativeContextDifferences([receipt], new Set(["source"]), current, topology)).toEqual([]);
  const differences = nativeContextDifferences([receipt], new Set(["source"]), new Map([["source", "new"]]), new Map([["generated:question", "new-topology"]]));
  expect(differences.map(difference => difference.reason)).toEqual(["content", "topology"]);
  expect(capture.sources[0]!.revision).not.toBe("new");
});
test("unloaded and removed sources cannot be falsely current, legacy receipts get no fabricated audit", () => {
  expect(nativeContextDifferences([receipt], new Set(["source"]), new Map(), new Map()).map(difference => difference.state)).toEqual(["unavailable", "unavailable"]);
  expect(nativeContextDifferences([receipt], new Set(), new Map(), new Map())[0]!.state).toBe("removed");
  expect(nativeContextDifferences([{ sessionId: "legacy", messageId: "question" }], new Set(), new Map(), new Map())).toEqual([]);
});
test("shallow scope ignores ancestor edits while full scope captures effective ancestry", () => {
  const roots = [{ source: "b", depth: "node" as const, excluded: false }];
  const graph = [{ source: "a", target: "b" }];
  expect(nativeContextTopology(graph, [], roots)).toEqual(nativeContextTopology([], [], roots));
  expect(nativeContextTopology(graph, [], [{ ...roots[0]!, depth: "full" }])).not.toEqual(nativeContextTopology([], [], [{ ...roots[0]!, depth: "full" }]));
});
test("equivalent full overrides and ordering have no change, exclusions alter the effective topology", () => {
  const graph = [{ source: "a", target: "b" }], roots = [{ source: "b", depth: "full" as const, excluded: false }, { source: "c", depth: "node" as const, excluded: false }];
  const initial = nativeContextTopology(graph, [], roots);
  expect(nativeContextTopology(graph, [{ ...graph[0]!, depth: "full", excluded: false }], [...roots].reverse())).toEqual(initial);
  expect(nativeContextTopology(graph, [{ ...graph[0]!, depth: "full", excluded: true }], roots)).not.toEqual(initial);
});
test("excluded root metadata and material ancestry modes cannot change effective context", () => {
  expect(nativeContextTopology([], [], [{ source: "unused", depth: "full", excluded: true }])).toEqual(nativeContextTopology([], [], []));
  expect(nativeContextTopology([], [], [{ source: "standalone:file", depth: "full", excluded: false }])).toEqual(nativeContextTopology([], [], [{ source: "standalone:file", depth: "node", excluded: false }]));
});
