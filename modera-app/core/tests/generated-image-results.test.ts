import { expect, it } from "vitest";
import { withoutGeneratedArtifacts } from "../apps/desktop/src/renderer/src/features/chat/generated-image-results";
import type { RunChangesSummary } from "@modera/contracts";
const path = "generated-images/00000000-0000-0000-0000-000000000000/image.png";
const summary: RunChangesSummary = {
  owner: "git",
  runId: "run",
  panelId: "review",
  resource: "{}",
  files: [
    { path, status: "added", added: 0, removed: 0 },
    {
      path: path.replace("image.png", "metadata.json"),
      status: "added",
      added: 7,
      removed: 0,
    },
  ],
  added: 7,
  removed: 0,
};
it("hides old generation-only review cards", () => {
  expect(withoutGeneratedArtifacts(summary, [path])).toBeUndefined();
});
it("keeps other edits and recalculates the visible totals", () => {
  const changed = {
    path: "avatar.png",
    status: "modified" as const,
    added: 2,
    removed: 1,
  };
  expect(
    withoutGeneratedArtifacts(
      { ...summary, files: [...summary.files, changed] },
      [path],
    ),
  ).toMatchObject({ files: [changed], added: 2, removed: 1 });
});
it("keeps ordinary image edits when no generation result produced them", () => {
  expect(withoutGeneratedArtifacts(summary, [])).toBe(summary);
});
