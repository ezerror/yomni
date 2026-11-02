import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import type {
  DirectoryGrantRequest,
  DirectoryGrantLease,
} from "@anypal/contracts/directory-grants";
export * from "@anypal/contracts/directory-grants";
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
