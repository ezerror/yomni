import { expect, test, vi } from "vitest";
import { resolveContextReferences } from "../src/frontend/features/chat/resolve-context-references";

const reference = {
  providerId: "provider",
  resourceId: "source",
  title: "Evidence",
  revision: "v1",
};
const errors = {
  unavailable: "unavailable",
  changed: () => "changed",
  limit: "limit",
};
test("all sending paths can share ordered, deduplicated native context resolution", async () => {
  const resolve = vi.fn(async () => ({
    text: "actual source",
    revision: "v1",
  }));
  expect(
    await resolveContextReferences(
      "Selected passage question",
      [reference, reference],
      resolve,
      errors,
    ),
  ).toBe("Selected passage question\n\n[Context: Evidence]\nactual source");
  expect(resolve).toHaveBeenCalledTimes(1);
});

test("async resolution uses the captured reference identities, labels and pinned revisions", async () => {
  const first = { ...reference },
    second = { ...reference, resourceId: "second", title: "Second evidence" };
  const values = [first, second];
  const resolve = vi.fn(async (value) => {
    if (value.resourceId === "source") {
      first.title = "Edited label";
      first.revision = "v2";
      second.resourceId = "replacement";
      second.title = "Edited second label";
      second.revision = "v2";
      values.push({ ...reference, resourceId: "late source" });
      await Promise.resolve();
    }
    return { text: `Original ${value.resourceId}`, revision: "v1" };
  });
  const result = await resolveContextReferences(
    "Original question",
    values,
    resolve,
    errors,
  );
  expect(resolve.mock.calls.map(([value]) => value.resourceId)).toEqual([
    "source",
    "second",
  ]);
  expect(result).toBe(
    "Original question\n\n[Context: Evidence]\nOriginal source\n\n[Context: Second evidence]\nOriginal second",
  );
});
test("stale, truncated or missing context never produces a sendable prompt", async () => {
  await expect(
    resolveContextReferences(
      "question",
      [reference],
      async () => ({ text: "old", revision: "v2" }),
      errors,
    ),
  ).rejects.toThrow("changed");
  await expect(
    resolveContextReferences(
      "question",
      [reference],
      async () => ({ text: "partial", revision: "v1", truncated: true }),
      errors,
    ),
  ).rejects.toThrow("limit");
  expect(
    (
      await resolveContextReferences(
        "question",
        [reference],
        async () => ({ text: "x".repeat(100001), revision: "v1" }),
        errors,
      )
    ).length,
  ).toBeGreaterThan(100001);
  await expect(
    resolveContextReferences(
      "question",
      [reference],
      async () => {
        throw Error("source missing");
      },
      errors,
    ),
  ).rejects.toThrow("source missing");
});

test("the complete prompt including reference labels has no application length quota", async () => {
  const resolve = vi.fn(async () => ({ text: "body", revision: "v1" }));
  const overhead = "\n\n[Context: Evidence]\nbody".length;
  expect(
    (
      await resolveContextReferences(
        "x".repeat(100000 - overhead),
        [reference],
        resolve,
        errors,
      )
    ).length,
  ).toBe(100000);
  expect(
    (
      await resolveContextReferences(
        "x".repeat(100001 - overhead),
        [reference],
        resolve,
        errors,
      )
    ).length,
  ).toBe(100001);
  const references = Array.from({ length: 1024 }, (_, index) => ({
    ...reference,
    resourceId: `source-${index}`,
  }));
  const expanded = await resolveContextReferences(
    "question",
    references,
    resolve,
    errors,
  );
  expect(resolve.mock.calls).toHaveLength(1026);
  expect(expanded.match(/\[Context: Evidence\]/g)).toHaveLength(1024);
});

test("duplicate sources cannot discard a pinned revision or conceal conflicting versions", async () => {
  const unpinned = {
    providerId: reference.providerId,
    resourceId: reference.resourceId,
    title: reference.title,
  };
  const resolve = vi.fn(async () => ({ text: "body", revision: "v2" }));
  for (const values of [
    [reference, unpinned],
    [unpinned, reference],
  ]) {
    await expect(
      resolveContextReferences("question", values, resolve, errors),
    ).rejects.toThrow("changed");
  }
  resolve.mockClear();
  await expect(
    resolveContextReferences(
      "question",
      [reference, { ...reference, revision: "v2" }],
      resolve,
      errors,
    ),
  ).rejects.toThrow("changed");
  expect(resolve).not.toHaveBeenCalled();
});

test("resolver mutation cannot replace a captured revision or display label", async () => {
  const original = { ...reference };
  await expect(
    resolveContextReferences(
      "question",
      [original],
      async (input) => {
        Object.assign(input, {
          revision: "v2",
          title: "Replacement",
          resourceId: "other",
        });
        return { text: "new evidence", revision: "v2" };
      },
      errors,
    ),
  ).rejects.toThrow("changed");
  expect(original).toEqual(reference);
  const result = await resolveContextReferences(
    "question",
    [original],
    async (input) => {
      Object.assign(input, { title: "Replacement", revision: "v2" });
      return { text: "pinned evidence", revision: "v1" };
    },
    errors,
  );
  expect(result).toBe("question\n\n[Context: Evidence]\npinned evidence");
});

test("ancestor mentions are consumed by a resolved descendant regardless of input order", async () => {
  const child = {
    ...reference,
    resourceId: "child",
    title: "Child",
    revision: "child-v1",
  };
  const consumed = {
    providerId: reference.providerId,
    resourceId: reference.resourceId,
    revision: "v1",
  };
  const resolve = async (
    source: import("@anypal/contracts").ComposerContextReference,
  ) =>
    source.resourceId === "child"
      ? {
          text: "actual ancestor and child",
          revision: "child-v1",
          consumedReferences: [consumed],
        }
      : { text: "actual ancestor", revision: "v1" };
  for (const values of [
    [reference, child],
    [child, reference],
  ])
    expect(
      await resolveContextReferences("question", values, resolve, errors),
    ).toBe("question\n\n[Context: Child]\nactual ancestor and child");
});

test("coverage chains retain the maximal body while unrelated identities remain separate", async () => {
  const values = [
    reference,
    { ...reference, resourceId: "middle" },
    { ...reference, resourceId: "last" },
    { ...reference, providerId: "other" },
  ];
  const result = await resolveContextReferences(
    "question",
    values,
    async (source) => ({
      text: source.resourceId,
      revision: "v1",
      consumedReferences:
        source.providerId === "other" || source.resourceId === "source"
          ? []
          : [
              {
                providerId: source.providerId,
                resourceId: source.resourceId === "last" ? "middle" : "source",
                revision: "v1",
              },
            ],
    }),
    errors,
  );
  expect(result).toBe(
    "question\n\n[Context: Evidence]\nlast\n\n[Context: Evidence]\nsource",
  );
});

test.each(["revision", "provider", "duplicate", "cycle"])(
  "invalid %s coverage cannot silently omit evidence",
  async (mode) => {
    const child = { ...reference, resourceId: "child" };
    await expect(
      resolveContextReferences(
        "question",
        [reference, child],
        async (source) => {
          const consumed = {
            providerId: mode === "provider" ? "foreign" : source.providerId,
            resourceId: source.resourceId === "child" ? "source" : "child",
            revision: mode === "revision" ? "v2" : "v1",
          };
          return {
            text: "body",
            revision: "v1",
            consumedReferences:
              source.resourceId === "child"
                ? mode === "duplicate"
                  ? [consumed, consumed]
                  : [consumed]
                : mode === "cycle"
                  ? [consumed]
                  : [],
          };
        },
        errors,
      ),
    ).rejects.toThrow(mode === "revision" ? "changed" : "unavailable");
  },
);

test("coverage does not bypass resolution errors or truncation in an explicitly mentioned ancestor", async () => {
  const child = { ...reference, resourceId: "child" };
  for (const mode of ["missing", "truncated"])
    await expect(
      resolveContextReferences(
        "question",
        [child, reference],
        async (source) => {
          if (source.resourceId === "source" && mode === "missing")
            throw Error("source missing");
          return {
            text: "body",
            revision: "v1",
            truncated: source.resourceId === "source" && mode === "truncated",
            consumedReferences:
              source.resourceId === "child"
                ? [
                    {
                      providerId: source.providerId,
                      resourceId: "source",
                      revision: "v1",
                    },
                  ]
                : [],
          };
        },
        errors,
      ),
    ).rejects.toThrow(mode === "missing" ? "source missing" : "limit");
});
