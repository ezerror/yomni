import type { ServiceHandle, ServiceCallScope } from "@yomni/contracts/plugin";
import type {
  NetworkProxySettings,
  NetworkProxySnapshot,
  NetworkProxyTestResult,
} from "@yomni/contracts/network-proxy";
export * from "@yomni/contracts/network-proxy";
export class NetworkProxyClient {
  constructor(
    private readonly handles: {
      query: ServiceHandle;
      management?: ServiceHandle;
    },
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new NetworkProxyClient(this.handles, scope);
  }
  snapshot() {
    return this.handles.query.call(
      "snapshot",
      {},
      this.scope,
    ) as Promise<NetworkProxySnapshot>;
  }
  /** Resolve one destination through the application's active proxy policy. */
  resolve(url: string) {
    return this.handles.query.call(
      "resolve",
      { url },
      this.scope,
    ) as Promise<string>;
  }
  save(settings: NetworkProxySettings) {
    return this.management().call(
      "save",
      settings,
      this.scope,
    ) as Promise<NetworkProxySettings>;
  }
  test(settings: NetworkProxySettings) {
    return this.management().call(
      "test",
      settings,
      this.scope,
    ) as Promise<NetworkProxyTestResult>;
  }
  private management() {
    if (!this.handles.management)
      throw new Error(
        "Connect network settings management before changing the proxy",
      );
    return this.handles.management;
  }
}
