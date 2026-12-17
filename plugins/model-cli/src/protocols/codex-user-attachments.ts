import { diagnosticError, type Attachment, type ChatMessage } from "@yomni/contracts";
import type { ImageCodecInspection } from "@yomni/contracts/image-codec";
import type { PluginContext, ServiceCallScope } from "@yomni/contracts/plugin";
import { AttachmentClient, type AttachmentUpload } from "@yomni/plugin-sdk/attachments";
import type { RuntimePorts } from "../adapter";
import { imageType } from "./image-bytes";
import { imageLabels } from "./codex-user-content";

/** Only an explicit native import can create attachments. Drop transient
 * base64 before writing the conversation, even if the decoder is offline. */
export async function attachCodexUserImages(
  rows: readonly ChatMessage[],
  host: PluginContext,
  scope: ServiceCallScope & { sessionId: string },
  diagnostic: RuntimePorts["diagnostic"],
): Promise<ChatMessage[]> {
  const result: ChatMessage[] = [];
  const upload = host.services?.attachmentUploads;
  const codec = host.services?.imageCodec;
  for (const row of rows) {
    if (row.role !== "user" || !row.images?.length) {
      result.push(row);
      continue;
    }
    const { images, ...message } = row;
    let attachments: Attachment[] = [];
    const report = (stage: "decode" | "upload", error: unknown) => {
      scope.signal?.throwIfAborted();
      diagnostic?.({ operation: `cli.codex.history.image.${stage}`, level: "warn", ...diagnosticError(error) }, scope.sessionId);
    };
    if (codec && upload) {
      const files: AttachmentUpload[] = [];
      for (const [index, image] of images.entries()) {
        scope.signal?.throwIfAborted();
        try {
          const bytes = Buffer.from(image.data, "base64");
          if (imageType(bytes) !== image.mimeType) throw new Error("IMAGE_BYTES_INVALID");
          const data = new Uint8Array(bytes);
          const inspection = await codec.call("inspect", { bytes: data }, scope) as ImageCodecInspection;
          if (inspection.empty) throw new Error("IMAGE_BYTES_INVALID");
          const ordinal = "ordinal" in image && typeof image.ordinal === "number" ? image.ordinal : index + 1;
          files.push({
            name: `image-${ordinal}.${image.mimeType === "image/png" ? "png" : "jpg"}`,
            mimeType: image.mimeType, bytes: data,
          });
        } catch (error) {
          report("decode", error instanceof Error && error.message === "IMAGE_BYTES_INVALID"
            ? { code: "UNSUPPORTED_ATTACHMENT" } : error);
        }
      }
      scope.signal?.throwIfAborted();
      if (files.length) try {
        const refs = await new AttachmentClient({ uploads: upload }, scope).uploadMany(files);
        if (refs.length !== files.length || refs.some((file, i) => !file.id ||
            file.mimeType !== files[i]!.mimeType || file.size !== files[i]!.bytes.length))
          throw Object.assign(new Error("Incomplete history image upload"), { code: "ATTACHMENT_UNAVAILABLE" });
        attachments = refs.map(({ id, name, size, mimeType }) => ({ id, name, size, mimeType }));
      } catch (error) { report("upload", error); }
    } else if (!codec) report("decode", { code: "UNAVAILABLE" });
    else report("upload", { code: "ATTACHMENT_UNAVAILABLE" });
    result.push({
      ...message,
      content: message.content || (attachments.length === images.length ? "" : imageLabels(images.length)),
      ...(attachments.length ? { attachments } : {}),
    });
  }
  return result;
}
