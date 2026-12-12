import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import type {
  GlobalShortcutLease,
  GlobalShortcutRegistration,
} from "@yomni/contracts/global-shortcuts";
export * from "@yomni/contracts/global-shortcuts";

export class GlobalShortcutsClient {
  constructor(private readonly handle: ServiceHandle) {}

  register(
    input: GlobalShortcutRegistration,
    scope?: ServiceCallScope,
  ): Promise<GlobalShortcutLease> {
    return this.handle.call(
      "register",
      input,
      scope,
    ) as Promise<GlobalShortcutLease>;
  }
}
