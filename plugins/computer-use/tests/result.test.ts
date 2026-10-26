import { expect, it } from "vitest";
import { normalizeResult, resultData } from "../src/result";
it("separates multimodal screenshots from text and preserves native failure semantics", () => {
  const output = normalizeResult({ isError: true, structuredContent: { code: "background_unavailable", effect: "refused" }, content: [{ type: "image", mimeType: "image/png", data: "YWJj" }, { type: "text", text: "duplicate" }] });
  expect(output).toMatchObject({ isError: true, contentTrust: "untrusted", data: { code: "background_unavailable" }, images: [{ mimeType: "image/png", data: "YWJj" }] });
  expect(output.text).toBeUndefined();
});
it("supports text-only MCP structured results without claiming plain text is JSON", () => {
  expect(resultData({ content: [{ type: "text", text: '{"snapshot_id":"s00000001"}' }] }).snapshot_id).toBe("s00000001");
  expect(normalizeResult({ content: [{ type: "text", text: "UIA unavailable" }] }).text).toBe("UIA unavailable");
  expect(() => normalizeResult({ content: [{ type: "image", mimeType: "image/svg+xml", data: "data" }] })).toThrow("INVALID_DRIVER_IMAGE");
});
