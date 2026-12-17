import type { Attachment, ToolImage } from "./domain";

import type { AttachmentClient } from "@yomni/plugin-sdk/attachments";

/** Only the attachment capabilities used by model input and native tool results. */
export interface RunAttachmentPort {
  resolve(ids: readonly string[]): Promise<readonly Attachment[]>;
  image(id: string): Promise<ToolImage>;
  uploadMany?: AttachmentClient["uploadMany"];
}
