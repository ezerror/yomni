import { z } from "zod";
import {
  ATTACHMENT_AUDIO_CAPABILITY,
  ATTACHMENT_DOCUMENT_CAPABILITY,
  type PluginBackendProvidersApi,
  type ServiceCallContext,
  type ToolContext,
} from "@anypal/contracts";
import { AttachmentService } from "./attachment-service";
import { attachmentTextRevision } from "./attachment-text";
const basic = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/tab-separated-values",
  "application/json",
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);
const office = new Set([
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel.sheet.binary.macroenabled.12",
  "application/vnd.ms-excel.sheet.macroenabled.12",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);
const resultSchema = z
  .object({
    text: z.string(),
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
    warnings: z.array(z.string()),
    durationSeconds: z.number().finite().nonnegative().optional(),
  })
  .strict();

/** Optional parsers use the standard provider/command dispatcher, never caller callbacks. */
export class AttachmentReader {
  constructor(
    private readonly attachments: AttachmentService,
    private readonly providers?: PluginBackendProvidersApi,
  ) {}
  private async extractor(id: string, context: ServiceCallContext) {
    const file = await this.attachments.get(id);
    if (basic.has(file.mimeType) || file.mimeType.startsWith("image/"))
      return undefined;
    const audio = file.mimeType.startsWith("audio/");
    if (!audio && !office.has(file.mimeType.toLowerCase()))
      throw new Error(
        "Export this file as PDF, DOCX, XLSX, PPTX or supported audio and attach it again",
      );
    const capability = audio
      ? ATTACHMENT_AUDIO_CAPABILITY
      : ATTACHMENT_DOCUMENT_CAPABILITY;
    const scope: ToolContext = {
      ...(context.projectId === undefined
        ? {}
        : { projectId: context.projectId }),
      sessionId: context.sessionId ?? "",
      runId: "attachment-extraction",
      signal: context.signal,
    };
    if (!this.providers?.isAvailable(capability.id, scope, 1))
      throw new Error(
        audio
          ? "Enable an audio transcription provider and prepare its speech model, then read this attachment again"
          : "Enable a document extraction provider, then read this attachment again",
      );
    return async (
      metadata: import("@anypal/contracts").Attachment,
      bytes: Buffer,
    ) => {
      const raw = await this.providers!.execute(
        capability.id,
        {
          attachmentId: metadata.id,
          name: metadata.name,
          mimeType: metadata.mimeType,
        },
        scope,
        1,
      );
      context.signal.throwIfAborted();
      const parsed = resultSchema.safeParse(raw);
      if (!parsed.success || audio !== (parsed.data.format === "audio"))
        throw new Error(
          "The attachment reader returned an invalid result; update its plugin and try again",
        );
      const { durationSeconds, ...content } = parsed.data;
      return {
        ...content,
        attachment: metadata,
        revision: attachmentTextRevision(bytes),
        ...(durationSeconds === undefined ? {} : { durationSeconds }),
      };
    };
  }
  async read(id: string, context: ServiceCallContext, offset = 0) {
    return this.attachments.read(
      id,
      offset,
      context.signal,
      await this.extractor(id, context),
    );
  }
  async extract(id: string, context: ServiceCallContext) {
    return this.attachments.extract(
      id,
      context.signal,
      await this.extractor(id, context),
    );
  }
}
