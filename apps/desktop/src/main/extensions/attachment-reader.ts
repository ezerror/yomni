import { z } from "zod";
import {
  ATTACHMENT_AUDIO_CAPABILITY,
  ATTACHMENT_DOCUMENT_CAPABILITY,
  type ToolContext,
} from "@anypal/contracts";
import type { PluginService } from "../plugins/plugin-service";
import { AttachmentService } from "./attachment-service";
import { attachmentTextRevision, MAX_EXTRACTED_CHARS } from "./attachment-text";

const basicTypes = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/tab-separated-values",
  "application/json",
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);
const officeTypes = new Set([
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel.sheet.binary.macroenabled.12",
  "application/vnd.ms-excel.sheet.macroenabled.12",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);
const resultSchema = z.object({
  text: z.string().max(MAX_EXTRACTED_CHARS),
  format: z.enum([
    "text",
    "pdf",
    "docx",
    "doc",
    "pptx",
    "ppt",
    "xlsx",
    "xls",
    "xlsb",
    "xlsm",
    "ods",
    "audio",
  ]),
  truncated: z.boolean(),
  warnings: z.array(z.string().max(500)).max(20),
  durationSeconds: z.number().finite().nonnegative().optional(),
});

/** The model keeps one reading tool; optional formats use public, scoped providers. */
export class AttachmentReader {
  constructor(
    private readonly attachments: AttachmentService,
    private readonly plugins: Pick<
      PluginService,
      "providerAvailable" | "providerExecute"
    >,
  ) {}

  async read(id: string, context: ToolContext, offset = 0): Promise<unknown> {
    context.signal.throwIfAborted();
    const file = await this.attachments.get(id);
    if (basicTypes.has(file.mimeType) || file.mimeType.startsWith("image/"))
      return this.attachments.read(id, offset, context.signal);
    const audio = file.mimeType.startsWith("audio/");
    if (!audio && !officeTypes.has(file.mimeType.toLowerCase()))
      throw new Error(
        "This file format could not be recognized. Export it as PDF, DOCX, XLSX, PPTX or WAV/MP3/M4A audio and attach it again.",
      );
    const capability = audio
      ? ATTACHMENT_AUDIO_CAPABILITY
      : ATTACHMENT_DOCUMENT_CAPABILITY;
    const allowed = [{ id: capability.id, version: capability.version }];
    const request = {
      id: "attachments.read",
      sessionId: context.sessionId,
      locale: "en",
    };
    if (
      !this.plugins.providerAvailable(
        "pal.host.attachments",
        capability.id,
        1,
        context,
        request,
        allowed,
      )
    )
      throw new Error(
        audio
          ? "No audio transcription provider is available. Enable a speech plugin and prepare its local speech model in plugin settings, then read this attachment again."
          : "No document extraction provider is available. Enable a document reader plugin, then read this attachment again.",
      );
    return this.attachments.read(
      id,
      offset,
      context.signal,
      async (metadata, bytes) => {
        await context.reportProgress?.(
          audio ? "Transcribing audio attachment" : "Extracting document text",
        );
        const raw = await this.plugins.providerExecute(
          "pal.host.attachments",
          capability.id,
          1,
          {
            attachmentId: metadata.id,
            name: metadata.name,
            mimeType: metadata.mimeType,
          },
          context,
          request,
          allowed,
        );
        context.signal.throwIfAborted();
        const result = resultSchema.safeParse(raw);
        if (!result.success)
          throw new Error(
            "The attachment reader returned an invalid result. Update the reader plugin and try again.",
          );
        if (audio !== (result.data.format === "audio"))
          throw new Error(
            "The attachment reader returned the wrong content type. Update the reader plugin and try again.",
          );
        const { durationSeconds, ...content } = result.data;
        return {
          ...content,
          attachment: metadata,
          revision: attachmentTextRevision(bytes),
          ...(durationSeconds === undefined ? {} : { durationSeconds }),
        };
      },
    );
  }
}
