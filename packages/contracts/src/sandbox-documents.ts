import type { ToolContext } from "./plugins";

/** Host renders bytes in an opaque document; plugins own the document protocol. */
export interface SandboxPreviewInput {
  html: string;
  width: number;
  appearance: "light" | "dark";
  waitMs: number;
  inspect: string;
  actions: readonly string[];
}
export interface SandboxPreviewResult {
  height: number;
  diagnostics: unknown;
  beforeActions?: unknown;
  actions: readonly { error?: string }[];
  errors: readonly string[];
  images: readonly { mimeType: string; data: string }[];
}
export interface PluginSandboxDocumentsApi {
  preview(
    input: SandboxPreviewInput,
    context: ToolContext,
  ): Promise<SandboxPreviewResult>;
}
export interface SandboxDocumentFrontendApi {
  open(html: string): Promise<{ url: string }>;
  release(url: string): Promise<void>;
  consumeUserGesture(input: {
    url: string;
    bounds: { x: number; y: number; width: number; height: number };
  }): Promise<boolean>;
}
