export const RESOURCE_CONTENT_READ_CONTRACT = {
  contract: "yomni.content.resources.read",
  apiVersion: 1,
} as const;
export const RESOURCE_CONTENT_WRITE_CONTRACT = {
  contract: "yomni.content.resources.write",
  apiVersion: 1,
} as const;
export const RESOURCE_CONTENT_PRESENTATION_CONTRACT = {
  contract: "yomni.content.resources.presentation",
  apiVersion: 1,
} as const;
export interface ResourceContentBytes {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}
export interface ResourceContentInput {
  readonly data: string;
  readonly name: string;
  readonly mimeType: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}
export interface ResourceContentReceipt {
  readonly kind: "resource";
  readonly path: string;
  readonly mimeType: string;
}
