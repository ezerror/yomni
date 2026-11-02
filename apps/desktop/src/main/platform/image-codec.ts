import { nativeImage } from "electron";
import type {
  ImageCodecTransformInput,
  ImageCodecTransformResult,
} from "@anypal/contracts/image-codec";

/** In-memory Electron codec; no application paths or account state enter the adapter. */
export function transformImage(
  input: ImageCodecTransformInput,
): ImageCodecTransformResult {
  const source = nativeImage.createFromBuffer(Buffer.from(input.bytes));
  if (source.isEmpty())
    throw new Error("The selected file is not a supported image");
  const size = source.getSize();
  const scale =
    input.fit === "cover"
      ? Math.max(input.width / size.width, input.height / size.height)
      : Math.min(input.width / size.width, input.height / size.height);
  const width = Math.max(
    input.fit === "cover" ? input.width : 1,
    Math.round(size.width * scale),
  );
  const height = Math.max(
    input.fit === "cover" ? input.height : 1,
    Math.round(size.height * scale),
  );
  let image = source.resize({ width, height, quality: "best" });
  if (input.fit === "cover")
    image = image.crop({
      x: Math.floor((width - input.width) / 2),
      y: Math.floor((height - input.height) / 2),
      width: input.width,
      height: input.height,
    });
  return { bytes: new Uint8Array(image.toPNG()), mime: "image/png" };
}
