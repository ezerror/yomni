import { workbenchServices } from "../services";

const thumbnails = new Map<string, Promise<string>>();
const previews = new Map<string, Promise<string>>();

export async function boundedImageCanvas(
  bytes: Uint8Array,
  mimeType: string,
  maxWidth: number,
  maxHeight: number,
): Promise<HTMLCanvasElement> {
  const image = await createImageBitmap(
    new Blob([Uint8Array.from(bytes).buffer], { type: mimeType }),
  );
  try {
    const scale = Math.min(1, maxWidth / image.width, maxHeight / image.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context)
      throw new Error("Image preview is unavailable. Try opening it again.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    image.close();
  }
}

/** Decode content in this frontend and retain only the bounded display result. */
export function attachmentImage(
  id: string,
  size: "thumbnail" | "preview",
): Promise<string> {
  const images = size === "thumbnail" ? thumbnails : previews;
  const key = id;
  const existing = images.get(key);
  if (existing) {
    images.delete(key);
    images.set(key, existing);
    return existing;
  }
  const result = (async () => {
    const { bytes, mimeType } = await workbenchServices().attachments.bytes(id);
    const [maxWidth, maxHeight] =
      size === "thumbnail" ? [160, 120] : [1800, 1400];
    return (
      await boundedImageCanvas(bytes, mimeType, maxWidth!, maxHeight!)
    ).toDataURL("image/png");
  })();
  images.set(key, result);
  while (images.size > (size === "thumbnail" ? 40 : 2))
    images.delete(images.keys().next().value!);
  void result.catch(() => {
    if (images.get(key) === result) images.delete(key);
  });
  return result;
}
