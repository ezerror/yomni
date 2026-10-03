import { expect, test } from "vitest";
import { compileNativeContext, validateNativeReferences } from "../src/native-references";
import type { NativeReference } from "../src/types";
const reference = (source: string, target: string): NativeReference => ({ source, target, depth: "node", excluded: false });

test("allows multiple independent parents and rejects references to absent nodes", () => {
  expect(() => validateNativeReferences(["a", "b", "c"], [], [reference("a", "c"), reference("b", "c")])).not.toThrow();
  expect(() => validateNativeReferences(["a"], [], [reference("missing", "a")])).toThrow("unavailable");
});

test("node and full references compile different ancestry, deduplicate parents and honor exclusions", () => {
  const turns = ["a", "b", "c"].map(id => ({ id, sessionId: "s", question: `Question ${id}`, answer: `Answer ${id}`, messageIds: [id], running: false, truncated: false }));
  const chain = [{ source: "s:a", target: "s:b" }];
  const shallow = compileNativeContext(turns, chain, [reference("s:b", "s:c")], "s:c");
  expect(shallow.nodeIds).toEqual(["s:b", "s:c"]);
  const full = compileNativeContext(turns, chain, [{ ...reference("s:b", "s:c"), depth: "full" }, reference("s:a", "s:c")], "s:c");
  expect(full.nodeIds).toEqual(["s:a", "s:b", "s:c"]);
  expect(full.text.match(/Answer a/g)).toHaveLength(1);
  const excluded = compileNativeContext(turns, chain, [{ ...reference("s:b", "s:c"), excluded: true }], "s:c");
  expect(excluded.nodeIds).toEqual(["s:c"]);
});
test("reference cycles include native structural ancestry; exclusion removes context participation", () => {
  const chain = [{ source: "a", target: "b" }];
  expect(() => validateNativeReferences(["a", "b"], chain, [reference("b", "a")])).toThrow("cycle");
  expect(() => validateNativeReferences(["a", "b"], chain, [{ ...reference("b", "a"), excluded: true }])).not.toThrow();
  expect(() => validateNativeReferences(["a", "b"], [], [reference("a", "b"), reference("a", "b")])).toThrow("Duplicate");
});
