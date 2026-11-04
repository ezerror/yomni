import { describe, expect, it } from "vitest";
import { HostError } from "../src/main/infrastructure/host-error";
import { hostIpcResult } from "../src/main/ipc/host-ipc-result";
import { RemoteHostError, unwrapHostResult } from "@anypal/contracts";
import { ResourceLifetime, ServiceError } from "@anypal/plugin-host";

describe("host IPC result", () => {
  it("preserves successful values across the run boundary", async () => {
    const result = await hostIpcResult(() => ({ runId: "run-1" }));
    expect(unwrapHostResult(result)).toEqual({ runId: "run-1" });
  });

  it("keeps business result fields inside the transport value", async () => {
    const value = { ok: false, status: "cancelled", reason: "business result" };
    expect(unwrapHostResult(await hostIpcResult(() => value))).toEqual(value);
  });

  it("transports AbortSignal cancellation without rejecting Electron invoke", async () => {
    const signal = AbortSignal.abort();
    const result = await hostIpcResult(() => signal.throwIfAborted());
    expect(result).toMatchObject({
      ok: false,
      error: { code: "CANCELLED", source: "plugin-service", retryable: false },
    });
    expect(() => unwrapHostResult(result)).toThrow(
      expect.objectContaining({ code: "CANCELLED" }),
    );
  });

  it("preserves owner errors across independently bundled plugin prototypes", async () => {
    const result = await hostIpcResult(() => {
      throw Object.assign(new Error("Project not found"), {
        code: "NOT_FOUND",
        source: "project-catalog",
        retryable: false,
      });
    });
    expect(result).toEqual({
      ok: false,
      error: {
        code: "NOT_FOUND",
        source: "project-catalog",
        message: "Project not found",
        retryable: false,
      },
    });
  });

  it("transports typed failures as data and restores a renderer error", async () => {
    const result = await hostIpcResult(() => {
      throw new HostError(
        "VISION_UNAVAILABLE",
        "run-input",
        "模型不支持视觉",
        false,
      );
    });
    expect(result).toEqual({
      ok: false,
      error: {
        code: "VISION_UNAVAILABLE",
        source: "run-input",
        message: "模型不支持视觉",
        retryable: false,
      },
    });
    try {
      unwrapHostResult(result);
      throw new Error("Expected a remote error");
    } catch (error) {
      expect(error).toBeInstanceOf(RemoteHostError);
      expect(error).toMatchObject({
        code: "VISION_UNAVAILABLE",
        source: "run-input",
        retryable: false,
        message: "模型不支持视觉",
      });
    }
  });

  it("preserves normal service cancellation without rejecting Electron invoke", async () => {
    const result = await hostIpcResult(() => {
      throw new ServiceError("CANCELLED", "Frontend service channel closed");
    });
    expect(result).toEqual({
      ok: false,
      error: {
        code: "CANCELLED",
        source: "plugin-service",
        message: "Frontend service channel closed",
        retryable: false,
      },
    });
    expect(() => unwrapHostResult(result)).toThrow(
      expect.objectContaining({ code: "CANCELLED" }),
    );
  });

  it("does not disguise unknown failures as expected host errors", async () => {
    await expect(
      hostIpcResult(() => {
        throw new Error("unexpected");
      }),
    ).rejects.toThrow("unexpected");
  });

  it.each(["quiesce", "revoke", "dispose"] as const)(
    "transports a resource lifetime's normal %s as cancellation",
    async (operation) => {
      const lifetime = new ResourceLifetime();
      await lifetime[operation]();
      expect(
        await hostIpcResult(() => lifetime.signal.throwIfAborted()),
      ).toMatchObject({
        ok: false,
        error: {
          code: "CANCELLED",
          source: "plugin-service",
          retryable: false,
        },
      });
      await lifetime.dispose();
    },
  );

  it("preserves a resource lifetime's explicit failure reason", async () => {
    const lifetime = new ResourceLifetime();
    const failure = new Error("Provider storage failed");
    await lifetime.dispose(failure);
    await expect(
      hostIpcResult(() => lifetime.signal.throwIfAborted()),
    ).rejects.toBe(failure);
  });
});
