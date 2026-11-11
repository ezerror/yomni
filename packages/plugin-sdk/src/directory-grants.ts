import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts/plugin";
import type {
  DirectoryGrantRequest,
  DirectoryGrantLease,
} from "@yomni/contracts/directory-grants";
export * from "@yomni/contracts/directory-grants";
export class DirectoryGrantsClient {
  constructor(private readonly handle: ServiceHandle) {}
  grant(
    input: DirectoryGrantRequest,
    scope?: ServiceCallScope,
  ): Promise<DirectoryGrantLease> {
    return this.handle.call(
      "grant",
      input,
      scope,
    ) as Promise<DirectoryGrantLease>;
  }
}
