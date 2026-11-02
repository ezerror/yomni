import type { ServiceHandle, ServiceCallScope } from "@anypal/contracts/plugin";
import type { ConfigurationCleanupScope } from "@anypal/contracts/configuration-lifecycle";
export * from "@anypal/contracts/configuration-lifecycle";
export class ConfigurationLifecycleClient {
  constructor(private readonly handle: ServiceHandle) {}
  forget(
    scope: ConfigurationCleanupScope,
    operation?: ServiceCallScope,
  ): Promise<void> {
    return this.handle.call("forget", { scope }, operation) as Promise<void>;
  }
}
