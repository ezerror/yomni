/** Connection tasks use a host-owned authenticated connection and an isolated operation. */
export interface ConnectionTaskInput {
  connectionId: string;
  model?: string;
  capability: string;
  content: string;
  references?: readonly string[];
}
export interface ConnectionTaskResult {
  output: string;
  images?: readonly {
    mimeType: "image/png" | "image/jpeg" | "image/webp";
    data: string;
  }[];
}
