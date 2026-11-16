/** Generic in-memory platform decoder; paths and application records never cross this port. */
export const IMAGE_CODEC_CONTRACT = {
  contract: "yomni.platform.image-codec",
  apiVersion: 1,
} as const;
export interface ImageCodecInspectInput {
  readonly bytes: Uint8Array;
}
export interface ImageCodecInspection {
  readonly empty: boolean;
  readonly width: number;
  readonly height: number;
}

export interface ImageCodecTransformInput {
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly fit: "cover" | "contain";
  readonly format: "png";
}
export interface ImageCodecTransformResult {
  readonly bytes: Uint8Array;
  readonly mime: "image/png";
}
