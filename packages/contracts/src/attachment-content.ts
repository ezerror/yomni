import type { PluginCapabilityDefinition } from "./plugin-providers";

/** Providers receive an authorized attachment reference, never a private storage path. */
export interface AttachmentContentInput {
  readonly attachmentId: string;
  readonly name: string;
  readonly mimeType: string;
}

export interface AttachmentContentResult {
  readonly text: string;
  readonly format: import("./session").AttachmentExtraction["format"];
  readonly truncated: boolean;
  readonly warnings: readonly string[];
  readonly durationSeconds?: number;
}

const inputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["attachmentId", "name", "mimeType"],
  properties: {
    attachmentId: { type: "string", pattern: "^[0-9a-fA-F-]{36}$" },
    name: { type: "string", minLength: 1, maxLength: 255 },
    mimeType: { type: "string", minLength: 1, maxLength: 200 },
  },
};

export const ATTACHMENT_DOCUMENT_CAPABILITY: PluginCapabilityDefinition = {
  id: "yomni.host.attachments.extract-document",
  version: 1,
  title: "Extract attachment text",
  locales: { "zh-CN": { title: "提取附件文字" } },
  inputSchema,
};

export const ATTACHMENT_AUDIO_CAPABILITY: PluginCapabilityDefinition = {
  id: "yomni.host.attachments.transcribe-audio",
  version: 1,
  title: "Transcribe audio attachments",
  locales: { "zh-CN": { title: "转写音频附件" } },
  inputSchema,
};
