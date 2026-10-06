import { expect, test } from "vitest";
import { nativeMaterialDifferences, propagateNativeMaterialDifferences } from "../src/native-material-staleness";

const sources = [{ attachmentId: "file", sessionId: "session", messageId: "a", revision: "old" }];
test("compares original material revision without replacing historical evidence", () => {
  expect(nativeMaterialDifferences(sources, new Set(["file"]), new Map([["file", "old"]]))).toEqual([]);
  expect(nativeMaterialDifferences(sources, new Set(["file"]), new Map([["file", "new"]]))).toEqual([{ attachmentId: "file", target: "session:a", generatedRevision: "old", currentRevision: "new", state: "changed" }]);
  expect(sources[0]!.revision).toBe("old");
});
test("removed and unavailable evidence are distinct, not silently current", () => {
  expect(nativeMaterialDifferences(sources, new Set(), new Map())[0]!.state).toBe("removed");
  expect(nativeMaterialDifferences(sources, new Set(["file"]), new Map())[0]!.state).toBe("unavailable");
});
test("propagates stale answer evidence across effective edges, including shallow references", () => {
  const differences = nativeMaterialDifferences(sources, new Set(), new Map());
  const result = propagateNativeMaterialDifferences(["session:a", "b", "c", "d"], [{ source: "session:a", target: "b" }], [{ source: "b", target: "c", depth: "node", excluded: false }, { source: "b", target: "d", depth: "full", excluded: true }], differences);
  expect([...result.keys()]).toEqual(["session:a", "b", "c"]);
  expect(result.get("c")).toEqual(differences);
});
test("exclusions override structural ancestry and cycles cannot repeat provenance", () => {
  const differences = nativeMaterialDifferences(sources, new Set(), new Map());
  expect([...propagateNativeMaterialDifferences(["session:a", "b"], [{ source: "session:a", target: "b" }], [{ source: "session:a", target: "b", depth: "full", excluded: true }], differences).keys()]).toEqual(["session:a"]);
  expect([...propagateNativeMaterialDifferences(["session:a", "b"], [{ source: "session:a", target: "b" }, { source: "b", target: "session:a" }], [], differences).keys()]).toEqual(["session:a", "b"]);
});
