import { fromBuffer } from "yauzl";

/** Names and upload MIME values are hints; recognizable file contents take priority. */
export const attachmentMimeTypes: Readonly<Record<string, string>> = {
  zip: "application/zip",
  md: "text/markdown",
  markdown: "text/markdown",
  json: "application/json",
  txt: "text/plain",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsb: "application/vnd.ms-excel.sheet.binary.macroenabled.12",
  xlsm: "application/vnd.ms-excel.sheet.macroenabled.12",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  m4a: "audio/mp4",
  m4b: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  webm: "video/webm",
  weba: "audio/webm",
  amr: "audio/amr",
};

const genericMime = "application/octet-stream";
const aliases: Readonly<Record<string, string>> = {
  "audio/mp3": "audio/mpeg",
  "audio/x-m4a": "audio/mp4",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/x-flac": "audio/flac",
  "application/x-zip-compressed": "application/zip",
};

function normalizedMime(value?: string): string | undefined {
  const mime = value?.split(";", 1)[0]?.trim().toLowerCase();
  if (
    !mime ||
    mime === genericMime ||
    mime === "binary/octet-stream" ||
    !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mime)
  )
    return undefined;
  return aliases[mime] ?? mime;
}

/** Inspect ZIP directory entries without expanding document bodies. */
function zipMime(bytes: Buffer): Promise<string> {
  return new Promise((resolve) => {
    fromBuffer(
      bytes,
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: true },
      (error, zip) => {
        if (error || !zip) {
          resolve("application/zip");
          return;
        }
        let settled = false;
        let entries = 0;
        let result = "application/zip";
        let hasVba = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (result === attachmentMimeTypes.xlsx && hasVba)
            result = attachmentMimeTypes.xlsm!;
          zip.close();
          resolve(result);
        };
        zip.on("error", finish);
        zip.on("end", finish);
        zip.on("entry", (entry) => {
          if (settled) return;
          if (++entries > 10000) {
            finish();
            return;
          }
          if (entry.fileName === "word/document.xml")
            result = attachmentMimeTypes.docx!;
          else if (entry.fileName === "xl/workbook.xml")
            result = attachmentMimeTypes.xlsx!;
          else if (entry.fileName === "xl/workbook.bin")
            result = attachmentMimeTypes.xlsb!;
          else if (entry.fileName === "xl/vbaProject.bin") hasVba = true;
          else if (entry.fileName === "ppt/presentation.xml")
            result = attachmentMimeTypes.pptx!;
          if (entry.fileName !== "mimetype" || entry.uncompressedSize > 256) {
            zip.readEntry();
            return;
          }
          zip.openReadStream(entry, (streamError, stream) => {
            if (streamError || !stream) {
              finish();
              return;
            }
            const chunks: Buffer[] = [];
            let length = 0;
            stream.on("error", finish);
            stream.on("data", (chunk: Buffer) => {
              length += chunk.length;
              if (length > 256) {
                stream.destroy();
                finish();
              } else chunks.push(chunk);
            });
            stream.on("end", () => {
              if (settled) return;
              const mime = Buffer.concat(chunks).toString("ascii").trim();
              if (mime === attachmentMimeTypes.ods) result = mime;
              zip.readEntry();
            });
          });
        });
        zip.readEntry();
      },
    );
  });
}

export async function detectAttachmentMime(
  name: string,
  data: Uint8Array,
  declaredMime?: string,
): Promise<string> {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const mimeHint = normalizedMime(declaredMime);
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  const nameHint = attachmentMimeTypes[extension];
  const starts = (signature: string, encoding: BufferEncoding = "ascii") =>
    bytes
      .subarray(0, Buffer.byteLength(signature, encoding))
      .equals(Buffer.from(signature, encoding));
  if (starts("89504e470d0a1a0a", "hex")) return "image/png";
  if (starts("ffd8ff", "hex")) return "image/jpeg";
  if (starts("GIF87a") || starts("GIF89a")) return "image/gif";
  if (starts("RIFF") && bytes.length >= 12) {
    const kind = bytes.toString("ascii", 8, 12);
    if (kind === "WAVE") return "audio/wav";
    if (kind === "WEBP") return "image/webp";
  }
  if (/%PDF-\d\.\d/.test(bytes.subarray(0, 1024).toString("latin1")))
    return "application/pdf";
  if (starts("fLaC")) return "audio/flac";
  if (starts("OggS"))
    return bytes.subarray(0, 8192).includes(Buffer.from("theora"))
      ? "video/ogg"
      : "audio/ogg";
  if (starts("#!AMR-WB\n")) return "audio/amr-wb";
  if (starts("#!AMR\n")) return "audio/amr";
  if (starts("#!SILK_V3") || starts("\u0002#!SILK_V3")) return "audio/silk";
  if (bytes[0] === 0xff && bytes[1] !== undefined && (bytes[1] & 0xf6) === 0xf0)
    return "audio/aac";
  if (
    starts("ID3") ||
    (bytes[0] === 0xff &&
      bytes[1] !== undefined &&
      (bytes[1] & 0xe0) === 0xe0 &&
      (bytes[1] & 0x06) !== 0 &&
      (bytes[1] & 0x18) !== 0x08)
  )
    return "audio/mpeg";
  if (bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp") {
    const brand = bytes.toString("ascii", 8, 12);
    const hasAudio = bytes.includes(Buffer.from("soun"));
    const hasVideo = bytes.includes(Buffer.from("vide"));
    return /^M4[ABP] |^F4[AB] /.test(brand) ||
      (hasAudio && !hasVideo) ||
      (!hasVideo && (mimeHint === "audio/mp4" || nameHint === "audio/mp4"))
      ? "audio/mp4"
      : "video/mp4";
  }
  if (starts("1a45dfa3", "hex")) {
    const header = bytes.subarray(0, 65536);
    if (header.includes(Buffer.from("webm"))) {
      const audio =
        header.includes(Buffer.from("A_OPUS")) ||
        header.includes(Buffer.from("A_VORBIS"));
      return (audio && !header.includes(Buffer.from("V_VP"))) ||
        mimeHint === "audio/webm" ||
        nameHint === "audio/webm"
        ? "audio/webm"
        : "video/webm";
    }
  }
  if (
    starts("504b0304", "hex") ||
    starts("504b0506", "hex") ||
    starts("504b0708", "hex")
  )
    return zipMime(bytes);
  if (starts("d0cf11e0a1b11ae1", "hex")) {
    if (bytes.includes(Buffer.from("WordDocument", "utf16le")))
      return attachmentMimeTypes.doc!;
    if (bytes.includes(Buffer.from("PowerPoint Document", "utf16le")))
      return attachmentMimeTypes.ppt!;
    if (
      bytes.includes(Buffer.from("Workbook", "utf16le")) ||
      bytes.includes(Buffer.from("Book\0", "utf16le"))
    )
      return attachmentMimeTypes.xls!;
    return [
      attachmentMimeTypes.doc,
      attachmentMimeTypes.xls,
      attachmentMimeTypes.ppt,
    ].includes(mimeHint ?? nameHint)
      ? (mimeHint ?? nameHint)!
      : genericMime;
  }
  return mimeHint ?? nameHint ?? genericMime;
}
