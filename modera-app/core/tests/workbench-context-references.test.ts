import { expect, test } from "vitest";
import { workbenchContextReferences } from "../apps/desktop/src/renderer/src/features/chat/workbench-context-references";

const source = {
  providerId: "canvas.nodes",
  resourceId: "a",
  title: "A",
  revision: "body-a",
};
const graph = {
  providerId: "canvas.drafts",
  resourceId: "draft",
  title: "Graph",
};
const consumed = [
  {
    providerId: source.providerId,
    resourceId: source.resourceId,
    revision: source.revision,
  },
];

test("preview and send can share exact pinned graph consumption without changing original reference chips", () => {
  const references = [
    source,
    { ...source },
    { ...source, resourceId: "b" },
    { ...source, providerId: "other.nodes" },
  ];
  expect(workbenchContextReferences(references, graph, consumed)).toEqual([
    references[2],
    references[3],
    graph,
  ]);
  expect(references).toHaveLength(4);
});
test("no graph or no explicit consumption never silently drops a source", () => {
  expect(workbenchContextReferences([source], undefined, consumed)).toEqual([
    source,
  ]);
  expect(workbenchContextReferences([source], graph)).toEqual([source, graph]);
});
test.each([undefined, "changed"])(
  "changed or unpinned chip %s cannot bypass graph revision validation",
  (revision) => {
    const reference = revision
      ? { ...source, revision }
      : {
          providerId: source.providerId,
          resourceId: source.resourceId,
          title: source.title,
        };
    expect(() =>
      workbenchContextReferences([reference], graph, consumed),
    ).toThrow("revision changed");
  },
);
test("duplicate consumption and empty pins reject rather than authorizing text-based deduplication", () => {
  expect(() =>
    workbenchContextReferences([source], graph, [...consumed, ...consumed]),
  ).toThrow();
  expect(() =>
    workbenchContextReferences([source], graph, [
      { ...consumed[0]!, revision: "" },
    ]),
  ).toThrow();
});
