import { expect, test, vi } from "vitest";
import { resolveContextReferences } from "../apps/desktop/src/renderer/src/features/chat/resolve-context-references";

const reference = { providerId: "provider", resourceId: "source", title: "Evidence", revision: "v1" };
const errors = { unavailable: "unavailable", changed: () => "changed", limit: "limit" };
test("all sending paths can share ordered, deduplicated native context resolution", async () => {
  const resolve = vi.fn(async () => ({ text: "actual source", revision: "v1" }));
  expect(await resolveContextReferences("Selected passage question", [reference, reference], resolve, errors)).toBe("Selected passage question\n\n[Context: Evidence]\nactual source");
  expect(resolve).toHaveBeenCalledTimes(1);
});
test("stale, truncated, missing or excessive context never produces a sendable prompt", async () => {
  await expect(resolveContextReferences("question", [reference], async () => ({ text: "old", revision: "v2" }), errors)).rejects.toThrow("changed");
  await expect(resolveContextReferences("question", [reference], async () => ({ text: "partial", revision: "v1", truncated: true }), errors)).rejects.toThrow("limit");
  await expect(resolveContextReferences("question", [reference], async () => ({ text: "x".repeat(100001), revision: "v1" }), errors)).rejects.toThrow("limit");
  await expect(resolveContextReferences("question", [reference], async () => { throw Error("source missing"); }, errors)).rejects.toThrow("source missing");
});

test("the complete prompt including reference labels must fit the exact budget", async () => {
  const resolve = vi.fn(async () => ({ text: "body", revision: "v1" }));
  const overhead = "\n\n[Context: Evidence]\nbody".length;
  expect((await resolveContextReferences("x".repeat(100000 - overhead), [reference], resolve, errors)).length).toBe(100000);
  await expect(resolveContextReferences("x".repeat(100001 - overhead), [reference], resolve, errors)).rejects.toThrow("limit");
});

test("duplicate sources cannot discard a pinned revision or conceal conflicting versions", async () => {
  const unpinned = { providerId: reference.providerId, resourceId: reference.resourceId, title: reference.title };
  const resolve = vi.fn(async () => ({ text: "body", revision: "v2" }));
  for (const values of [[reference, unpinned], [unpinned, reference]]) {
    await expect(resolveContextReferences("question", values, resolve, errors)).rejects.toThrow("changed");
  }
  resolve.mockClear();
  await expect(resolveContextReferences("question", [reference, { ...reference, revision: "v2" }], resolve, errors)).rejects.toThrow("changed");
  expect(resolve).not.toHaveBeenCalled();
});
