import { describe, expect, it } from "vitest";
import { HostError } from "../apps/desktop/src/main/infrastructure/host-error";
import { hostIpcResult } from "../apps/desktop/src/main/ipc/host-ipc-result";
import {
  RemoteHostError,
  unwrapHostIpcResult,
} from "../apps/desktop/src/preload/host-ipc-result";

describe("host IPC result", () => {
  it("preserves successful values across the run boundary", async () => {
    const result = await hostIpcResult(() => ({ runId: "run-1" }));
    expect(unwrapHostIpcResult(result)).toEqual({ runId: "run-1" });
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
      unwrapHostIpcResult(result);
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

  it("does not disguise unknown failures as expected host errors", async () => {
    await expect(
      hostIpcResult(() => {
        throw new Error("unexpected");
      }),
    ).rejects.toThrow("unexpected");
  });
});
