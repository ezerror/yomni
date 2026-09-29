import { HostError, type HostErrorCode } from "../infrastructure/host-error";

export type HostIpcResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: HostErrorCode;
        readonly source: string;
        readonly message: string;
        readonly retryable: boolean;
      };
    };

/** Electron discards custom Error properties on rejected invoke calls. */
export async function hostIpcResult<T>(
  action: () => T | Promise<T>,
): Promise<HostIpcResult<T>> {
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
