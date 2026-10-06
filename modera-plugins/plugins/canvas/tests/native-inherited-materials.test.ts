import { expect, test } from "vitest";
import { nativeInheritedMaterials } from "../src/native-inherited-materials";
import type { NativeCanvas } from "../src/types";

const material = "standalone:material";
const receipts: NativeCanvas["draftReceipts"] = [{ draftId: "draft", sessionId: "session", messageId: "parent", sources: [{ source: material, depth: "full", excluded: false }] }];
const structural = [{ source: "session:parent", target: "session:child" }];
const root = { source: "session:child", depth: "full" as const, excluded: false };

test("full ancestry inherits exact material identities, shallow and excluded ancestry do not", () => {
  expect(nativeInheritedMaterials(structural, [], [root], receipts)).toEqual([material]);
  expect(nativeInheritedMaterials(structural, [], [{ ...root, depth: "node" }], receipts)).toEqual([]);
  expect(nativeInheritedMaterials(structural, [{ ...structural[0]!, depth: "node", excluded: false }], [root], receipts)).toEqual([]);
  expect(nativeInheritedMaterials(structural, [{ ...structural[0]!, depth: "full", excluded: true }], [root], receipts)).toEqual([]);
});

test("explicit material roots deduplicate inherited evidence and exclusion takes precedence", () => {
  expect(nativeInheritedMaterials(structural, [], [root, { source: material, depth: "node", excluded: false }], receipts)).toEqual([material]);
  expect(nativeInheritedMaterials(structural, [], [root, { source: material, depth: "full", excluded: true }], receipts)).toEqual([]);
  expect(nativeInheritedMaterials(structural, [], [{ ...root, excluded: true }], receipts)).toEqual([]);
});

test("captured effective materials propagate even when not explicit roots, while unrelated receipts do not", () => {
  const context = { draftId: "draft", revision: 0, textHash: "a".repeat(64), textLength: 1, roots: [], sources: [{ source: material, kind: "material" as const, revision: "b".repeat(64) }] };
  expect(nativeInheritedMaterials(structural, [], [root], [{ ...receipts[0]!, sources: [], context }])).toEqual([material]);
  expect(nativeInheritedMaterials(structural, [], [root], [{ ...receipts[0]!, sessionId: "other" }])).toEqual([]);
  expect(nativeInheritedMaterials(structural, [], [root], [{ ...receipts[0]!, sources: [{ source: material, depth: "full", excluded: true }] }])).toEqual([]);
});

test("an upstream material exclusion persists, with an explicit current include overriding it", () => {
  const excludedChild = { draftId: "child", sessionId: "session", messageId: "child", sources: [{ source: "session:parent", depth: "full" as const, excluded: false }, { source: material, depth: "full" as const, excluded: true }] };
  expect(nativeInheritedMaterials(structural, [], [root], [...receipts, excludedChild])).toEqual([]);
  expect(nativeInheritedMaterials(structural, [], [root, { source: material, depth: "full", excluded: false }], [...receipts, excludedChild])).toEqual([material]);
});
