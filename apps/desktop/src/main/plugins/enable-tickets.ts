import { randomUUID } from "node:crypto";
import { HostError } from "../infrastructure/host-error";

/** Short-lived, single-use confirmation bound to window, scope and manifest. */
export class EnableTickets {
  private entries = new Map<string, { binding: string; expires: number }>();
  issue(binding: string): string {
    for (const [id, entry] of this.entries)
      if (entry.expires < Date.now()) this.entries.delete(id);
    if (this.entries.size >= 32)
      this.entries.delete(this.entries.keys().next().value!);
    const token = randomUUID();
    this.entries.set(token, { binding, expires: Date.now() + 120000 });
    return token;
  }
  consume(token: string | undefined, binding: string): void {
    const entry = this.entries.get(token ?? "");
    this.entries.delete(token ?? "");
    if (!entry || entry.expires < Date.now() || entry.binding !== binding)
      throw new HostError(
        "INVALID_STATE",
        "plugin-authorization",
        "Plugin confirmation expired or changed; reopen the confirmation",
        true,
      );
  }
}
