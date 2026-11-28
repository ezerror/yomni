import { expect, it } from "vitest";
import { diffPageSize, lineDiff, unifiedLineDiff } from "@yomni/ui/line-diff";

it("pages whole-file additions and removals with their original line numbers", () => {
  const lines = Array.from({ length: 214 }, (_, index) => `line ${index + 1}`);
  const full = `${lines.join("\n")}\n`;
  const first = lineDiff("", full, 1);
  const last = lineDiff("", full, 1, diffPageSize);

  expect(first.rows).toHaveLength(200);
  expect(last).toMatchObject({ rowCount: 214, added: 214, removed: 0 });
  expect(last.rows).toHaveLength(14);
  expect(last.rows.at(-1)).toEqual({ right: { line: 214, text: "line 214", changed: true } });
  expect(lineDiff(full, "", 5, diffPageSize).rows[0]).toEqual({
    left: { line: 205, text: "line 201", changed: true },
  });
});

it("retains aligned line numbers when a page starts during a replacement", () => {
  const patch = [
    "@@ -10,205 +30,219 @@",
    " context",
    ...Array.from({ length: 204 }, (_, index) => `-old ${index + 1}`),
    ...Array.from({ length: 218 }, (_, index) => `+new ${index + 1}`),
    "@@ -400 +420 @@",
    " next hunk",
  ].join("\n");
  const first = unifiedLineDiff(patch);
  const last = unifiedLineDiff(patch, diffPageSize);

  expect(first.rows).toHaveLength(200);
  expect(last).toMatchObject({ rowCount: 220, added: 218, removed: 204 });
  expect(last.rows[0]).toEqual({
    left: { line: 210, text: "old 200", changed: true },
    right: { line: 230, text: "new 200", changed: true },
  });
  expect(last.rows.at(-2)).toMatchObject({ right: { line: 248, text: "new 218", changed: true } });
  expect(last.rows.at(-1)).toEqual({
    left: { line: 400, text: "next hunk", changed: false },
    right: { line: 420, text: "next hunk", changed: false },
  });
});
