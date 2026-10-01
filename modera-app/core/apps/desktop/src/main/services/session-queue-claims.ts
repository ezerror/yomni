import type { SessionId } from "@modera/contracts";

/** Ephemeral ownership of pending inputs; persistence remains in the conversation repository. */
export class SessionQueueClaims {
  private readonly bySession = new Map<SessionId, Set<string>>();

  has(sessionId: SessionId, messageId: string): boolean {
    return this.bySession.get(sessionId)?.has(messageId) ?? false;
  }

  hasAny(sessionId: SessionId): boolean {
    return (this.bySession.get(sessionId)?.size ?? 0) > 0;
  }

  claim(sessionId: SessionId, messageId: string): boolean {
    if (this.has(sessionId, messageId)) return false;
    const claims = this.bySession.get(sessionId) ?? new Set<string>();
    claims.add(messageId);
    this.bySession.set(sessionId, claims);
    return true;
  }

  claimMany(sessionId: SessionId, messageIds: readonly string[]): void {
    for (const messageId of messageIds) this.claim(sessionId, messageId);
  }

  release(sessionId: SessionId, messageId: string): void {
    const claims = this.bySession.get(sessionId);
    claims?.delete(messageId);
    if (!claims?.size) this.bySession.delete(sessionId);
  }

  releaseMany(sessionId: SessionId, messageIds: readonly string[]): void {
    for (const messageId of messageIds) this.release(sessionId, messageId);
  }

  clear(sessionId: SessionId): void {
    this.bySession.delete(sessionId);
  }
}
