import type { ServiceHandle, ServiceCallScope } from "@yomni/contracts/plugin";
import type { ConfigurationCleanupScope } from "@yomni/contracts/configuration-lifecycle";
export * from "@yomni/contracts/configuration-lifecycle";
export class ConfigurationLifecycleClient {
  constructor(private readonly handle: ServiceHandle) {}
  forget(
    scope: ConfigurationCleanupScope,
    operation?: ServiceCallScope,
  ): Promise<void> {
    return this.handle.call("forget", { scope }, operation) as Promise<void>;
  }
}
