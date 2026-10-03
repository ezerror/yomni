import { randomUUID } from "node:crypto";
import type { NativeConversationRequest } from "@modera/contracts";

interface Pending {
  parentId: number;
  request: NativeConversationRequest;
  phase: "pending" | "claiming" | "claimed";
  validate(): Promise<void>;
  finish(error?: string): void;
}

/** Two-phase handoff: validate again immediately before the standard renderer sends. */
export class NativeConversationRequests {
  private pending = new Map<string, Pending>();
  private parents = new Set<number>();
  constructor(private readonly timeoutMs = 30000) {}
  async request(parentId: number, input: Omit<NativeConversationRequest, "requestId">, validate: () => Promise<void>, dispatch: (request: NativeConversationRequest) => void): Promise<void> {
    if (this.parents.has(parentId)) throw new Error("Native conversation request already pending");
    this.parents.add(parentId);
    try {
      await validate();
      const request = { ...input, requestId: randomUUID() };
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => entry.finish("Native conversation request timed out; do not automatically retry"), this.timeoutMs);
        const entry: Pending = { parentId, request, phase: "pending", validate, finish: error => {
          if (this.pending.get(request.requestId) !== entry) return;
          clearTimeout(timer); this.pending.delete(request.requestId);
          if (error) reject(new Error(error)); else resolve();
        } };
        this.pending.set(request.requestId, entry);
        try { dispatch(structuredClone(request)); } catch (cause) { entry.finish(String(cause)); }
      });
    } finally { this.parents.delete(parentId); }
  }
  async claim(parentId: number, requestId: string): Promise<void> {
    const entry = this.pending.get(requestId);
    if (!entry || entry.parentId !== parentId || entry.phase !== "pending") throw new Error("Native conversation request unavailable");
    entry.phase = "claiming";
    try {
      await entry.validate();
      if (this.pending.get(requestId) !== entry) throw new Error("Native conversation request expired");
      entry.phase = "claimed";
    } catch (cause) { entry.finish(String(cause)); throw cause; }
  }
  complete(parentId: number, requestId: string, error?: string): void {
    const entry = this.pending.get(requestId);
    if (!entry || entry.parentId !== parentId) throw new Error("Native conversation request unavailable");
    if (!error && entry.phase !== "claimed") throw new Error("Native conversation request was not claimed");
    entry.finish(error);
  }
}
