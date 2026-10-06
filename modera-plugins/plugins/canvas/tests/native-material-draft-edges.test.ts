import { expect, test } from "vitest";
import { nativeMaterialDraftEdges } from "../src/native-material-draft-edges";
test("material generation edges retain exact receipt identity and exclusion without becoming native references", () => {
  const receipts = [{ draftId: "draft", sessionId: "native", messageId: "user", sources: [{ source: "standalone:file", depth: "full" as const, excluded: false }, { source: "one:u1", depth: "node" as const, excluded: false }, { source: "standalone:excluded", depth: "node" as const, excluded: true }] }];
  const saved = structuredClone(receipts);
  expect(nativeMaterialDraftEdges(receipts)).toEqual([
    { id: "draft-material:draft:standalone:file", source: "standalone:file", target: "native:user", excluded: false },
    { id: "draft-material:draft:standalone:excluded", source: "standalone:excluded", target: "native:user", excluded: true },
  ]);
  expect(receipts).toEqual(saved);
  expect(nativeMaterialDraftEdges(undefined)).toEqual([]);
});
