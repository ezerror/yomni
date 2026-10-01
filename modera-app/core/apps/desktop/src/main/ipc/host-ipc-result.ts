import type { HostResult } from "@modera/contracts";
import { HostError } from "../infrastructure/host-error";

/** Electron discards custom Error properties on rejected invoke calls. */
export async function hostIpcResult<T>(
  action: () => T | Promise<T>,
): Promise<HostResult<T>> {
  try {
    return { ok: true, value: await action() };
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    return {
      ok: false,
      error: {
        code: error.code,
        source: error.source,
        message: error.message,
        retryable: error.retryable,
      },
    };
  }
}
