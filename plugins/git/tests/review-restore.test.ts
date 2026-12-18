import { expect, it } from "vitest";
import { matchesReviewCheckpoint } from "../ui/review-restore";

it("reuses the live selection only when the full checkpoint matches", () => {
  const current = { scope: { kind: "branch", ref: "main" }, selected: { path: "file" } };
  const saved = { scope: current.scope, path: "file" };
  expect(matchesReviewCheckpoint(current, saved)).toBe(true);
  expect(matchesReviewCheckpoint(current, { ...saved, path: "other" })).toBe(false);
  expect(matchesReviewCheckpoint(current, { ...saved, scope: { kind: "branch", ref: "other" } })).toBe(false);
  expect(matchesReviewCheckpoint(current, { ...saved, runId: "other" })).toBe(false);
  expect(matchesReviewCheckpoint({ ...current, gitError: true }, saved)).toBe(false);
  expect(matchesReviewCheckpoint(current, {})).toBe(false);
});
