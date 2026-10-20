import { expect, it } from "vitest";
import {
  withoutGeneratedArtifacts,
  withGeneratedImageReferences,
} from "../apps/desktop/src/renderer/src/features/chat/generated-image-results";
import type { RunChangesSummary } from "@modera/contracts";
it("restores saved image references into older reply bodies without duplicating new replies", () => {
  const calls = [{ id: "image", name: "image_generate", input: {} }];
  const results = new Map([
    [
      "image",
      {
        id: "result",
        role: "tool" as const,
        createdAt: "",
        content: JSON.stringify({
          kind: "generated-image",
          path: "C:\\images\\image.png",
        }),
        images: [{ mimeType: "image/png" as const, data: "AA==" }],
      },
    ],
  ]);
  const content = withGeneratedImageReferences("完成", calls, results);
  expect(content).toBe("完成\n\n![生成图片](<C:/images/image.png>)");
  expect(withGeneratedImageReferences(content, calls, results)).toBe(content);
});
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
