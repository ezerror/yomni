import { afterEach, expect, it, vi } from "vitest";
import type { RunId, SessionId } from "@modera/contracts";
import { ApprovalService } from "../apps/desktop/src/main/tools/approval-service";

afterEach(() => vi.useRealTimers());

it("distinguishes an explicit refusal from an approval timeout", async () => {
  vi.useFakeTimers();
  const service = new ApprovalService();
  const context = {
    sessionId: "s" as SessionId,
    runId: "r" as RunId,
    signal: new AbortController().signal,
  };
  const call = { id: "call", name: "search", input: {} };
  const declined = service.request(call, context);
  service.resolve(service.list()[0]!.id, false);
  await expect(declined).resolves.toBe(false);
  const timedOut = service.request(call, context);
  const assertion = expect(timedOut).rejects.toThrow("APPROVAL_TIMEOUT");
  await vi.advanceTimersByTimeAsync(120_000);
  await assertion;
  expect(service.list()).toEqual([]);
});
