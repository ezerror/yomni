import { expect, it } from "vitest";
import { toolGroupCounts } from "../ui/features/chat/tool-group-counts";

it("groups known actions in first-seen order and retains unclassified tools", () => {
  const counts = toolGroupCounts([
    { cli: { icon: "terminal" } },
    { definition: { presentation: { kind: "file" } } },
    { cli: { icon: "terminal" } },
    { definition: { presentation: { kind: "edit" } } },
    { cli: { icon: "edit" } },
    { cli: { icon: "search" } },
    {},
    { definition: { presentation: { kind: "terminal" } } },
  ]);
  expect([...counts]).toEqual([
    ["command", 2],
    ["file", 1],
    ["edit", 2],
    ["search", 1],
    ["other", 1],
    ["terminal", 1],
  ]);
});
