import { randomUUID } from "node:crypto";
import type {
  NativeConversationRequest,
  NativeConversationReceipt,
} from "@anypal/contracts";

interface Pending {
  parentId: number;
  request: NativeConversationRequest;
  phase: "pending" | "claiming" | "claimed";
  validate(): Promise<void>;
  finish(error?: string, receipt?: NativeConversationReceipt): void;
}

/** Two-phase handoff: validate again immediately before the standard renderer sends. */
export class NativeConversationRequests {
  private pending = new Map<string, Pending>();
  constructor(private readonly timeoutMs?: number) {}
  async request(
    parentId: number,
    input: Omit<NativeConversationRequest, "requestId">,
    validate: () => Promise<void>,
    dispatch: (request: NativeConversationRequest) => void,
    signal?: AbortSignal,
  ): Promise<NativeConversationReceipt | undefined> {
    signal?.throwIfAborted();
    await validate();
    signal?.throwIfAborted();
    const request = { ...input, requestId: randomUUID() };
    return await new Promise<NativeConversationReceipt | undefined>(
      (resolve, reject) => {
        const timer =
          this.timeoutMs === undefined
            ? undefined
            : setTimeout(
                () =>
                  entry.finish(
                    "Native conversation request timed out; do not automatically retry",
                  ),
                this.timeoutMs,
              );
        const entry: Pending = {
          parentId,
          request,
          phase: "pending",
          validate,
          finish: (error, receipt) => {
            if (this.pending.get(request.requestId) !== entry) return;
            clearTimeout(timer);
            signal?.removeEventListener("abort", cancelled);
            this.pending.delete(request.requestId);
            if (error) reject(new Error(error));
            else resolve(receipt);
          },
        };
        const cancelled = () =>
          entry.finish(
            String(signal?.reason ?? "Native conversation request cancelled"),
          );
        this.pending.set(request.requestId, entry);
        signal?.addEventListener("abort", cancelled, { once: true });
        if (signal?.aborted) {
          cancelled();
          return;
        }
        try {
          dispatch(structuredClone(request));
        } catch (cause) {
          entry.finish(String(cause));
        }
      },
    );
  }
  async claim(parentId: number, requestId: string): Promise<void> {
    const entry = this.pending.get(requestId);
    if (!entry || entry.parentId !== parentId || entry.phase !== "pending")
      throw new Error("Native conversation request unavailable");
    entry.phase = "claiming";
    try {
      await entry.validate();
      if (this.pending.get(requestId) !== entry)
        throw new Error("Native conversation request expired");
      entry.phase = "claimed";
    } catch (cause) {
      entry.finish(String(cause));
      throw cause;
    }
  }
  claimedRequest(
    parentId: number,
    requestId: string,
  ): NativeConversationRequest {
    const entry = this.pending.get(requestId);
    if (!entry || entry.parentId !== parentId || entry.phase !== "claimed")
      throw new Error("Native conversation request unavailable");
    return structuredClone(entry.request);
  }
  complete(
    parentId: number,
    requestId: string,
    error?: string,
    receipt?: NativeConversationReceipt,
  ): void {
    const entry = this.pending.get(requestId);
    if (!entry || entry.parentId !== parentId)
      throw new Error("Native conversation request unavailable");
    if (!error && entry.phase !== "claimed")
      throw new Error("Native conversation request was not claimed");
    entry.finish(error, receipt);
  }
}
