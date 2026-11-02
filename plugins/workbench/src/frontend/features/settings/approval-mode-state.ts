import type { ApprovalMode } from "@anypal/contracts";

/** Permission mode belongs to the application, not an individual composer. */
export class ApprovalModeState {
  private mode: ApprovalMode = "ask";
  private revision = 0;
  private pending: Promise<void> | undefined;
  private listeners = new Set<() => void>();

  getSnapshot = (): ApprovalMode => this.mode;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  set(mode: ApprovalMode): void {
    this.revision += 1;
    if (this.mode === mode) return;
    this.mode = mode;
    this.listeners.forEach((listener) => listener());
  }

  refresh(read: () => Promise<ApprovalMode>): Promise<void> {
    if (this.pending) return this.pending;
    const revision = this.revision;
    this.pending = read()
      .then((mode) => {
        if (revision === this.revision) this.set(mode);
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }
}

export const approvalModeState = new ApprovalModeState();
