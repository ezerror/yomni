import { it, expect } from "vitest";
import { buildRunObservation } from "../apps/desktop/src/main/services/run-observation";
import type { ChatMessage } from "@modera/contracts";
const scope = { projectId: "p", sessionId: "s", runId: "r" };
const message = (
  id: string,
  role: ChatMessage["role"],
  content: string,
): ChatMessage => ({ id, role, content, createdAt: "2026-01-01" });

it("excludes previous tasks and system policy while preserving current evidence IDs", () => {
  const result = buildRunObservation(
    scope,
    [
      message("old", "user", "other project task"),
      message("u", "user", "current"),
      message("policy", "system", "secret policy"),
      message("tool", "tool", "exit 0"),
    ],
    "u",
  )!;
  expect(result.messages.map((item) => item.id)).toEqual(["u", "tool"]);
  expect(result.truncated).toBe(false);
  expect(buildRunObservation(scope, [], "missing")).toBeUndefined();
});

it("marks truncated evidence and keeps the payload bounded even for JSON-escaped content", () => {
  const result = buildRunObservation(
    scope,
    Array.from({ length: 100 }, (_, index) =>
      message(String(index), "user", '\"'.repeat(5000)),
    ),
    "0",
  )!;
  expect(result.truncated).toBe(true);
  expect(result.messages[0]!.truncated).toBe(true);
  expect(JSON.stringify(result).length).toBeLessThan(12500);
});
