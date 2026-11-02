import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import type { ComposerAttachmentChange } from "@anypal/contracts/composer-attachments";
export * from "@anypal/contracts/composer-attachments";

export class ComposerAttachmentsClient {
  constructor(
    private readonly handle: ServiceHandle,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new ComposerAttachmentsClient(this.handle, scope);
  }
  async stage(input: ComposerAttachmentChange): Promise<void> {
    await this.handle.call("stage", input, this.scope);
  }
}
