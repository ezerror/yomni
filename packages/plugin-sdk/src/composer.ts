import type { ServiceHandle, ServiceCallScope } from "@anypal/contracts/plugin";
import type {
  ComposerInvocation,
  ComposerOperation,
  ComposerOperationResults,
  ComposerOwnedDescriptor,
} from "@anypal/contracts/composer";
export * from "@anypal/contracts/composer";
/** Typed input coordinator consumer; no producer callbacks or mutable draft objects cross the service. */
export class ComposerInputsClient {
  constructor(
    private readonly handles: {
      query: ServiceHandle;
      operations?: ServiceHandle;
    },
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new ComposerInputsClient(this.handles, scope);
  }
  list() {
    return this.handles.query.call("list", {}, this.scope) as Promise<
      readonly ComposerOwnedDescriptor[]
    >;
  }
  call<Operation extends ComposerOperation>(
    input: ComposerInvocation<Operation>,
  ) {
    if (!this.handles.operations)
      return Promise.reject(
        new Error("Enable composer operations before using an input action"),
      );
    return this.handles.operations.call("call", input, this.scope) as Promise<
      ComposerOperationResults[Operation]
    >;
  }
  async cancel(requestId: string) {
    if (!this.handles.operations) return;
    await this.handles.operations.call("cancel", { requestId }, this.scope);
  }
}
