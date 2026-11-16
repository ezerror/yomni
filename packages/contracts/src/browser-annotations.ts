import type { Attachment } from "./session";

export const BROWSER_ANNOTATIONS_CONTRACT = {
  contract: "yomni.browser.annotations",
  apiVersion: 1,
} as const;

export interface BrowserAnnotationSubmit {
  readonly instanceId?: string;
  readonly token: string;
  readonly comment: string;
}
export interface BrowserAnnotationRemove {
  readonly instanceId: string;
  readonly id: string;
}
export interface BrowserAnnotationOperations {
  submit(input: BrowserAnnotationSubmit): Promise<Attachment>;
  remove(input: BrowserAnnotationRemove): Promise<void>;
}
