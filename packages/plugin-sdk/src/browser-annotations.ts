import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import type {
  BrowserAnnotationOperations,
  BrowserAnnotationRemove,
  BrowserAnnotationSubmit,
} from "@anypal/contracts/browser-annotations";
export * from "@anypal/contracts/browser-annotations";

export class BrowserAnnotationsClient implements BrowserAnnotationOperations {
  constructor(
    private readonly handle: ServiceHandle,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new BrowserAnnotationsClient(this.handle, scope);
  }
  submit(
    input: BrowserAnnotationSubmit,
  ): ReturnType<BrowserAnnotationOperations["submit"]> {
    return this.handle.call("submit", input, this.scope) as ReturnType<
      BrowserAnnotationOperations["submit"]
    >;
  }
  async remove(input: BrowserAnnotationRemove): Promise<void> {
    await this.handle.call("remove", input, this.scope);
  }
}
