import type { Attachment, AttachmentExtraction, CodeReviewAnnotation, ToolImage } from "./session";
import type { BrowserAnnotationMetadata } from "./web-preview";
export type { Attachment, AttachmentExtraction, ToolImage } from "./session";

export const ATTACHMENT_CONTENT_CONTRACT = {
  contract: "yomni.attachments.content",
  apiVersion: 1,
} as const;
export const ATTACHMENT_CATALOG_CONTRACT = {
  contract: "yomni.attachments.catalog",
  apiVersion: 1,
} as const;
export const ATTACHMENT_UPLOADS_CONTRACT = {
  contract: "yomni.attachments.uploads",
  apiVersion: 1,
} as const;
export const ATTACHMENT_IMPORTS_CONTRACT = {
  contract: "yomni.attachments.imports",
  apiVersion: 1,
} as const;
export const ATTACHMENT_MATERIALS_READ_CONTRACT = {
  contract: "yomni.attachments.materials.read",
  apiVersion: 1,
} as const;
export const ATTACHMENT_MATERIALS_WRITE_CONTRACT = {
  contract: "yomni.attachments.materials.write",
  apiVersion: 1,
} as const;

export interface AttachmentUpload {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly previewText?: string | undefined;
  readonly mimeType?: string | undefined;
  readonly browserAnnotation?: BrowserAnnotationMetadata | undefined;
  readonly codeReviewAnnotation?: CodeReviewAnnotation | undefined;
}

export function formatCodeReviewAnnotation(annotation: CodeReviewAnnotation): string {
  const { path, side, startLine, endLine, comment, excerpt } = annotation;
  return [
    "Code review feedback",
    `File: ${path}`,
    `Diff side: ${side === "before" ? "before change" : "after change"}`,
    `Lines: ${startLine === endLine ? startLine : `${startLine}–${endLine}`}`,
    `User comment: ${comment}`,
    "Code as shown during review:",
    excerpt,
  ].join("\n");
}
export interface AttachmentMaterialScope {
  readonly owner: string;
  readonly projectId?: string | undefined;
}
export interface AttachmentFile extends Attachment {
  readonly path: string;
}
export interface AttachmentBytes {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}
export interface AttachmentTextPage extends Attachment {
  readonly content: string;
  readonly offset: number;
  readonly offsetUnit: "utf16-code-units";
  readonly nextOffset: number | null;
  readonly revision: string;
  readonly format: AttachmentExtraction["format"];
  readonly truncated: boolean;
  readonly pages?: number;
  readonly durationSeconds?: number;
  readonly warnings: readonly string[];
}

/** Attachment bytes and parsing belong to the provider, never its consumers. */
export interface AttachmentContentOperations {
  clone(id: string): Promise<Attachment>;
  remove(ids: readonly string[]): Promise<void>;
  get(id: string): Promise<AttachmentFile>;
  bytes(id: string): Promise<AttachmentBytes>;
  resolve(ids?: readonly string[]): Promise<Attachment[]>;
  image(id: string): Promise<ToolImage>;
  read(
    id: string,
    offset?: number,
    signal?: AbortSignal,
  ): Promise<AttachmentTextPage>;
  extract(id: string, signal?: AbortSignal): Promise<AttachmentExtraction>;
}
