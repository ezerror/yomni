import { expect, test } from "vitest";
import { matchNativeContextCapture, nativeContextHash, recordNativeContextCapture, type NativeContextCapture } from "../src/native-context-capture";

const draftId = "22222222-2222-4222-8222-222222222222";
const text = "Original material evidence";
const capture: NativeContextCapture = { draftId, revision: 0, textHash: nativeContextHash(text), textLength: text.length, roots: [{ source: "standalone:file", depth: "full", excluded: false }], sources: [{ source: "standalone:file", kind: "material", revision: "a".repeat(64) }] };
test("only the exact native final graph block verifies a candidate", () => {
  expect(matchNativeContextCapture([capture], draftId, 0, `Question\n\n[Context: Canvas draft context]\n${text}`)).toEqual(capture);
  for (const content of [text, `Question\n\n[Context: wrong]\n${text}`, `Question\n\n[Context: Canvas draft context]\n${text} changed`]) expect(matchNativeContextCapture([capture], draftId, 0, content)).toBeUndefined();
  expect(matchNativeContextCapture([capture], draftId, 1, `Question\n\n[Context: Canvas draft context]\n${text}`)).toBeUndefined();
});
test("identical text cannot guess among different graph origins", () => {
  const other = { ...capture, roots: [{ source: "standalone:other", depth: "full" as const, excluded: false }] };
  expect(matchNativeContextCapture([capture, other], draftId, 0, `Question\n\n[Context: Canvas draft context]\n${text}`)).toBeUndefined();
});
test("an empty compiled graph matches the native trimmed header without inventing sources", () => {
  const empty = { ...capture, textHash: nativeContextHash(""), textLength: 0, sources: [], roots: [] };
  expect(matchNativeContextCapture([empty], draftId, 0, "Question\n\n[Context: Canvas draft context]")).toEqual(empty);
});
test("candidate storage is idempotent, detached and bounded without eviction", () => {
  const captures: NativeContextCapture[] = [];
  const candidate = structuredClone(capture);
  recordNativeContextCapture(captures, candidate); recordNativeContextCapture(captures, candidate);
  candidate.sources[0]!.revision = "b".repeat(64);
  expect(captures).toHaveLength(1);
  expect(captures[0]!.sources[0]!.revision).toBe("a".repeat(64));
  expect(() => recordNativeContextCapture(Array.from({ length: 1000 }, () => capture), { ...capture, textHash: "b".repeat(64) })).toThrow("budget");
});
