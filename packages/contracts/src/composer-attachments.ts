import type { Attachment } from "./session";

export const COMPOSER_ATTACHMENTS_CONTRACT = {
  contract: "yomni.composer.attachments",
  apiVersion: 1,
} as const;
export const COMPOSER_ATTACHMENT_DRAFT_TOPIC = "yomni.composer.attachments";
export type ComposerAttachmentChange =
  | { readonly attachmentId: string; readonly replaceAttachmentId?: string }
  | { readonly removeAnnotationId: string };
/** The Composer owner resolves content and supplies the actual invocation scope. */
export type ComposerAttachmentDraft = {
  readonly projectId?: string;
  readonly sessionId?: string;
} & (
  | { readonly attachment: Attachment; readonly replaceAttachmentId?: string }
  | { readonly removeAnnotationId: string }
);
