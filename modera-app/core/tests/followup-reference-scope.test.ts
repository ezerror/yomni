import { expect, test } from "vitest";
import { followupNeedsDraft } from "../apps/desktop/src/renderer/src/features/chat/followup-reference-scope";

const graph = {
  providerId: "nodes",
  resourceId: "tail",
  revision: "body-tail",
  title: "Tail",
};
const ancestor = {
  providerId: "nodes",
  resourceId: "ancestor",
  revision: "body-ancestor",
  title: "Ancestor",
};
const resolved = {
  text: "Full captured graph",
  revision: graph.revision,
  truncated: false,
  consumedReferences: [ancestor],
};

test("a fixed current source or represented ancestor stays a native continuation", () => {
  expect(followupNeedsDraft(graph, resolved, [graph, ancestor])).toBe(false);
  expect(followupNeedsDraft(graph, resolved, [])).toBe(false);
});

test("an independent node or material requires an editable multi-source draft", () => {
  expect(
    followupNeedsDraft(graph, resolved, [
      { ...ancestor, resourceId: "independent" },
    ]),
  ).toBe(true);
  expect(
    followupNeedsDraft(graph, resolved, [
      { ...ancestor, providerId: "materials" },
    ]),
  ).toBe(true);
  expect(
    followupNeedsDraft(graph, resolved, [{ ...ancestor, revision: "changed" }]),
  ).toBe(true);
  expect(
    followupNeedsDraft(graph, { ...resolved, consumedReferences: [] }, [
      ancestor,
    ]),
  ).toBe(true);
});

test("changed, unpinned or partial current graphs cannot authorize continuation", () => {
  expect(() =>
    followupNeedsDraft(graph, { ...resolved, revision: "changed" }, [ancestor]),
  ).toThrow("changed");
  const { revision: _revision, ...unpinned } = graph;
  expect(() => followupNeedsDraft(unpinned, resolved, [ancestor])).toThrow(
    "changed",
  );
  expect(() =>
    followupNeedsDraft(graph, { ...resolved, truncated: true }, [ancestor]),
  ).toThrow("changed");
});
