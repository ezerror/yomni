import { readJson, writeJson } from "../infrastructure/atomic-json";
import type { ApprovalMode } from "@anypal/contracts";

const modes = new Set<ApprovalMode>(["ask", "smart", "full"]);

/** Host-owned preference; renderer state is only a view of this value. */
export class ApprovalModeStore {
  private current: ApprovalMode = "ask";
  private queue = Promise.resolve();
  constructor(private readonly path: string) {}

  async initialize(): Promise<void> {
    const value = await readJson<unknown>(this.path, "ask");
    this.current = modes.has(value as ApprovalMode)
      ? (value as ApprovalMode)
      : "ask";
  }
  get(): ApprovalMode {
    return this.current;
  }
  set(value: ApprovalMode): Promise<void> {
    if (!modes.has(value)) throw new Error("Invalid approval mode");
    const operation = this.queue.then(async () => {
      await writeJson(this.path, value);
      this.current = value;
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}
