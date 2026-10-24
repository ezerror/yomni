import { expect, it } from "vitest";
import { serializeToolResult } from "../../../packages/agent-host/src/tool-result";

it("preserves ordinary structured results exactly", () => {
  const value = { path: "a.ts", lines: ["one", "two"], hasMore: false };
  expect(serializeToolResult(value)).toBe(JSON.stringify(value));
});

it("retains metadata and both ends of oversized logs", () => {
  const output = serializeToolResult({
    stdout: "START" + "x".repeat(100_000) + "END",
    exitCode: 1,
    path: "test.log",
    hasMore: true,
  });
  expect(output.length).toBeLessThanOrEqual(24_000);
  const result = JSON.parse(output);
  expect(result.truncated).toBe(true);
  expect(result.preview.exitCode).toBe(1);
  expect(result.preview.stdout).toContain("START");
  expect(result.preview.stdout).toContain("END");
});

it("keeps a bounded structured preview of large lists and escaped text", () => {
  const output = serializeToolResult({
    entries: Array.from({ length: 10_000 }, (_, i) => ({
      name: `file${i}`,
      content: '"\\\n'.repeat(100),
    })),
    nextCursor: 10_000,
  });
  expect(output.length).toBeLessThanOrEqual(24_000);
  const result = JSON.parse(output);
  expect(result.preview.nextCursor).toBe(10_000);
  expect(Array.isArray(result.preview.entries)).toBe(true);
  expect(result.preview.entries.length).toBeLessThanOrEqual(20);
});
