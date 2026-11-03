import type { HostResult } from "@anypal/contracts";
import { ServiceError } from "@anypal/plugin-host";

/** Electron discards custom Error properties on rejected invoke calls. */
export async function hostIpcResult<T>(
  action: () => T | Promise<T>,
): Promise<HostResult<T>> {
  try {
    return { ok: true, value: await action() };
  } catch (error) {
    if (error instanceof ServiceError) {
      return {
        ok: false,
        error: {
          code: error.code,
          source: "plugin-service",
          message: error.message,
          retryable: error.code === "UNAVAILABLE" || error.code === "TIMEOUT",
        },
      };
    }
    if (error instanceof Error && error.name === "AbortError") {
      return {
        ok: false,
        error: {
          code: "CANCELLED",
          source: "plugin-service",
          message: error.message,
          retryable: false,
        },
      };
    }
    // Owner bundles have independent Error prototypes; preserve the public error fields.
    if (
      !error ||
      typeof error !== "object" ||
      !("code" in error) ||
      !("source" in error) ||
      !("message" in error) ||
      !("retryable" in error) ||
      typeof error.code !== "string" ||
      typeof error.source !== "string" ||
      typeof error.message !== "string" ||
      typeof error.retryable !== "boolean"
    )
      throw error;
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
