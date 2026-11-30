import type { ServiceHandle, ServiceCallScope } from "@yomni/contracts/plugin";
import type {
  StorageConfigureResult,
  StorageSnapshot,
} from "@yomni/contracts/storage-usage";
export * from "@yomni/contracts/storage-usage";
export class StorageUsageClient {
  constructor(
    private readonly handle: ServiceHandle,
    private readonly scope?: ServiceCallScope,
    private readonly management?: ServiceHandle,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new StorageUsageClient(this.handle, scope, this.management);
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
  areas() {
    return this.handle.call("areas", {}, this.scope) as Promise<
      import("@yomni/contracts/storage-usage").StorageArea[]
    >;
  }
  open(id: string) {
    return this.management!.call("open", { id }, this.scope);
  }
  clear(id: string) {
    return this.management!.call(
      "clear",
      { id },
      { ...this.scope, timeoutMs: 120000 },
    );
  }
  configure(id: string, reset = false) {
    return this.management!.call(
      "configure",
      { id, reset },
      { ...this.scope, timeoutMs: 120000 },
    ) as Promise<StorageConfigureResult>;
  }
  changes() {
    return this.handle.subscribe(
      "changed",
      this.scope,
    ) as AsyncIterableIterator<StorageSnapshot>;
  }
}
