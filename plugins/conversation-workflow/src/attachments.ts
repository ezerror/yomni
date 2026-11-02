import type { Attachment } from "@anypal/contracts";
export interface WorkflowAttachments {
  validate(ids: readonly string[]): Promise<void>;
  clone(id: string): Promise<Attachment>;
  remove(ids: readonly string[]): Promise<void>;
}
