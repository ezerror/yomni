import { afterEach, expect, it, vi } from "vitest";
import type { RunId, SessionId } from "@modera/contracts";
import { ApprovalService } from "../apps/desktop/src/main/tools/approval-service";
import { ApprovalModeStore } from "../apps/desktop/src/main/tools/approval-mode";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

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

it("persists approval mode and asks only for unknown or risky actions in smart mode", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-approval-mode-"));
  try {
    const path = join(root, "mode.json");
    const store = new ApprovalModeStore(path);
    await store.initialize();
    expect(store.get()).toBe("ask");
    const service = new ApprovalService(
      undefined,
      store,
      (call) => call.name === "read",
    );
    const context = {
      sessionId: "s" as SessionId,
      runId: "r" as RunId,
      signal: new AbortController().signal,
    };
    await service.setMode("smart");
    await expect(
      service.request({ id: "1", name: "read", input: {} }, context),
    ).resolves.toBe(true);
    const risky = service.request(
      { id: "2", name: "write", input: {} },
      context,
    );
    expect(service.list()).toHaveLength(1);
    await service.resolve(service.list()[0]!.id, false);
    await expect(risky).resolves.toBe(false);
    await service.setMode("full");
    await expect(
      service.request({ id: "3", name: "write", input: {} }, context),
    ).resolves.toBe(true);
    const reloaded = new ApprovalModeStore(path);
    await reloaded.initialize();
    expect(reloaded.get()).toBe("full");
    expect(() => reloaded.set("invalid" as never)).toThrow(
      "Invalid approval mode",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
