export type PreviewKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "document"
  | "spreadsheet"
  | "presentation";

const formats: Record<string, PreviewKind> = {};
for (const [kind, extensions] of Object.entries({
  image: "png jpg jpeg jfif webp gif bmp svg avif ico",
  video: "mp4 webm mov m4v ogv mkv avi mpg mpeg wmv 3gp",
  audio: "mp3 mp4a m4a wav ogg oga opus flac aac aif aiff weba wma",
  pdf: "pdf",
  document: "docx",
  spreadsheet: "xlsx xls xlsm xlsb ods csv tsv",
  presentation: "pptx",
}))
  for (const extension of extensions.split(" "))
    formats[extension] = kind as PreviewKind;

export const previewKind = (path: string): PreviewKind | undefined =>
  formats[path.split(".").at(-1)?.toLowerCase() ?? ""];

export const unsupportedFormat = (path: string) =>
  /\.(doc|ppt|key|pages|numbers|odt|odp|heic|heif|tiff?|zip|7z|rar|gz|tar|exe|dll|sqlite|db|wasm|woff2?|ttf|otf|glb|gltf|stl|blend)$/i.test(
    path,
  );

export const MAX_EDIT_BYTES = 10 * 1024 * 1024;
export const TEXT_PAGE_BYTES = 256 * 1024;
