/** Byte reads use the same workspace and filesystem authority as other file operations. */
export const FILESYSTEM_BYTES_CONTRACT = {
  contract: "yomni.filesystem.bytes",
  apiVersion: 1,
  transport: "clone",
} as const;

export const FILESYSTEM_MAX_READ_BYTES = 32 * 1024 * 1024;

export interface FilesystemReadBytesInput {
  readonly workspacePath: string;
  readonly path: string;
  readonly maxBytes?: number;
}

export interface FilesystemBytes {
  readonly bytes: Uint8Array;
}
