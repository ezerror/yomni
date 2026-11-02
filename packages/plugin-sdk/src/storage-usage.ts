import type { ServiceHandle, ServiceCallScope } from "@anypal/contracts/plugin";
import type { StorageSnapshot } from "@anypal/contracts/storage-usage";
export * from "@anypal/contracts/storage-usage";
export class StorageUsageClient {
  constructor(
    private readonly handle: ServiceHandle,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new StorageUsageClient(this.handle, scope);
  }
  read() {
    return this.handle.call("read", {}, this.scope) as Promise<StorageSnapshot>;
  }
  refresh() {
    return this.handle.call(
      "refresh",
      {},
      this.scope,
    ) as Promise<StorageSnapshot>;
  }
  changes() {
    return this.handle.subscribe(
      "changed",
      this.scope,
    ) as AsyncIterableIterator<StorageSnapshot>;
  }
}
