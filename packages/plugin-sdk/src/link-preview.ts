import type { ServiceHandle, ServiceCallScope } from "@yomni/contracts/plugin";
import type { LinkPreview } from "@yomni/contracts/link-preview";
export * from "@yomni/contracts/link-preview";
export class LinkPreviewClient {
  constructor(
    private readonly handle: ServiceHandle,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new LinkPreviewClient(this.handle, scope);
  }
  get(url: string) {
    return this.handle.call("get", { url }, this.scope) as Promise<LinkPreview>;
  }
}
