import { expect, it } from "vitest";
import { resolveHeaderVariables } from "@yomni/model-catalog";
it("resolves aliases and omits context headers outside conversations", () => {
  const headers = {
    "X-Session": "app-{{session_id}}-${conversation_id}",
    "X-Client": "Yomni",
  };
  expect(resolveHeaderVariables(headers, "session-1")).toEqual({
    "X-Session": "app-session-1-session-1",
    "X-Client": "Yomni",
  });
  expect(resolveHeaderVariables(headers)).toEqual({ "X-Client": "Yomni" });
  expect(() => resolveHeaderVariables(headers, "bad\r\nvalue")).toThrow();
});
