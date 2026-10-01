import { expect, it } from "vitest";
import type { SessionId } from "@modera/contracts";
import { SessionQueueClaims } from "../apps/desktop/src/main/services/session-queue-claims";

it("owns queue claims per session until release or clear", () => {
  const claims = new SessionQueueClaims();
  const first = "first" as SessionId;
  const second = "second" as SessionId;
  expect(claims.claim(first, "a")).toBe(true);
  expect(claims.claim(first, "a")).toBe(false);
  claims.claimMany(first, ["a", "b"]);
  expect(claims.hasAny(first)).toBe(true);
  expect(claims.has(second, "a")).toBe(false);
  claims.releaseMany(first, ["a", "b"]);
  expect(claims.hasAny(first)).toBe(false);
  claims.claim(second, "a");
  claims.clear(second);
  expect(claims.hasAny(second)).toBe(false);
});
