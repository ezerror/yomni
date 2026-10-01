import type { Attachment, ToolImage } from "@modera/contracts";

/** Only the attachment capabilities needed by run preparation and model input. */
export interface RunAttachmentPort {
  resolve(ids: readonly string[]): Promise<readonly Attachment[]>;
  image(id: string): Promise<ToolImage>;
}
