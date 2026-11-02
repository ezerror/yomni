import type { ServiceHandle, ServiceCallScope } from "@anypal/contracts/plugin";
import type {
  FilesystemReadBytesInput,
  FilesystemBytes,
} from "@anypal/contracts/filesystem";
export * from "@anypal/contracts/filesystem";

/** Frontend-safe consumer of the filesystem owner's ordinary byte service. */
export class FilesystemClient {
  constructor(
    private readonly handle: ServiceHandle,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope): FilesystemClient {
    return new FilesystemClient(this.handle, { ...this.scope, ...scope });
  }
  readBytes(input: FilesystemReadBytesInput): Promise<FilesystemBytes> {
    return this.handle.call(
      "read",
      input,
      this.scope,
    ) as Promise<FilesystemBytes>;
  }
}
