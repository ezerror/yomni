import JSZip from "jszip";
import { expect, test } from "vitest";
import {
  attachmentMimeTypes,
  detectAttachmentMime,
} from "../src/main/extensions/attachment-format";

test("file contents identify an audio attachment with a .bin name", async () => {
  const wave = Buffer.alloc(6844);
  wave.write("RIFF");
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write("WAVEfmt ", 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(16000, 24);
  wave.writeUInt32LE(32000, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write("data", 36);
  wave.writeUInt32LE(wave.length - 44, 40);
  expect(await detectAttachmentMime("audio-123.bin", wave)).toBe("audio/wav");
  expect(await detectAttachmentMime("wrong.pdf", wave, "application/pdf")).toBe(
    "audio/wav",
  );
});

test.each([
  ["ID3\x04\x00\x00", "audio/mpeg"],
  ["fLaC\x00\x00\x00\x22", "audio/flac"],
  ["OggS\x00\x02OpusHead", "audio/ogg"],
  ["#!AMR\n", "audio/amr"],
  ["#!SILK_V3", "audio/silk"],
])(
  "misnamed voice files preserve their detected codec (%s)",
  async (header, mime) => {
    expect(
      await detectAttachmentMime("recording.bin", Buffer.from(header)),
    ).toBe(mime);
  },
);

test("M4A is identified without an extension and MP4 video stays video", async () => {
  const m4a = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from("ftypM4A "),
  ]);
  const audioMp4 = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from("ftypisomhdlr\0\0\0\0soun"),
  ]);
  const videoMp4 = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from("ftypisomhdlr\0\0\0\0vide"),
  ]);
  expect(await detectAttachmentMime("clip.bin", m4a)).toBe("audio/mp4");
  expect(await detectAttachmentMime("clip.bin", audioMp4)).toBe("audio/mp4");
  expect(await detectAttachmentMime("clip.m4a", videoMp4, "audio/mp4")).toBe(
    "video/mp4",
  );
});

test.each([
  ["fff15080001ffc", "audio/aac"],
  ["fffb906400000000", "audio/mpeg"],
  ["ffd8ffe000104a464946", "image/jpeg"],
])(
  "binary media signatures override a misleading text name (%s)",
  async (hex, mime) => {
    expect(
      await detectAttachmentMime(
        "wrong.txt",
        Buffer.from(hex, "hex"),
        "text/plain",
      ),
    ).toBe(mime);
  },
);

test("WebM audio is distinguished from a video track", async () => {
  const header = Buffer.from("1a45dfa3", "hex");
  expect(
    await detectAttachmentMime(
      "recording.bin",
      Buffer.concat([header, Buffer.from("webmA_OPUS")]),
    ),
  ).toBe("audio/webm");
  expect(
    await detectAttachmentMime(
      "recording.bin",
      Buffer.concat([header, Buffer.from("webmA_OPUSV_VP9")]),
    ),
  ).toBe("video/webm");
});

test("recognizable document/image bytes override a false upload MIME", async () => {
  expect(
    await detectAttachmentMime(
      "wrong.mp3",
      Buffer.from("%PDF-1.7\n"),
      "audio/mpeg",
    ),
  ).toBe("application/pdf");
  expect(
    await detectAttachmentMime(
      "wrong.txt",
      Buffer.from("89504e470d0a1a0a", "hex"),
      "text/plain",
    ),
  ).toBe("image/png");
  expect(
    await detectAttachmentMime("wrong.bin", Buffer.from("RIFF\0\0\0\0WEBP")),
  ).toBe("image/webp");
});

test.each([
  ["word/document.xml", "docx"],
  ["xl/workbook.xml", "xlsx"],
  ["xl/workbook.bin", "xlsb"],
  ["ppt/presentation.xml", "pptx"],
])(
  "Office ZIP content identifies a .bin attachment (%s)",
  async (path, extension) => {
    const zip = new JSZip();
    zip.file(path, "<document />");
    const bytes = await zip.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
    });
    expect(
      await detectAttachmentMime("attachment.bin", bytes, "application/zip"),
    ).toBe(attachmentMimeTypes[extension]);
  },
);

test("ODS and macro-enabled workbooks are identified from their archive entries", async () => {
  const ods = new JSZip();
  ods.file("mimetype", attachmentMimeTypes.ods!);
  ods.file("content.xml", "<document />");
  expect(
    await detectAttachmentMime(
      "attachment.bin",
      await ods.generateAsync({ type: "nodebuffer" }),
    ),
  ).toBe(attachmentMimeTypes.ods);
  const xlsm = new JSZip();
  xlsm.file("xl/vbaProject.bin", Buffer.from([1, 2, 3]));
  xlsm.file("xl/workbook.xml", "<workbook />");
  expect(
    await detectAttachmentMime(
      "attachment.bin",
      await xlsm.generateAsync({ type: "nodebuffer" }),
    ),
  ).toBe(attachmentMimeTypes.xlsm);
});

test.each([
  ["WordDocument", "doc"],
  ["Workbook", "xls"],
  ["PowerPoint Document", "ppt"],
])(
  "legacy Office compound files retain a detectable format (%s)",
  async (streamName, extension) => {
    const bytes = Buffer.concat([
      Buffer.from("d0cf11e0a1b11ae1", "hex"),
      Buffer.alloc(64),
      Buffer.from(streamName, "utf16le"),
    ]);
    expect(await detectAttachmentMime("attachment.bin", bytes)).toBe(
      attachmentMimeTypes[extension],
    );
  },
);

test("upload MIME and filename are fallback hints, unknown binary stays unknown", async () => {
  const unknown = Buffer.from([0, 5, 19, 0, 254, 123]);
  expect(await detectAttachmentMime("unknown.bin", unknown)).toBe(
    "application/octet-stream",
  );
  expect(
    await detectAttachmentMime(
      "unknown.bin",
      unknown,
      "application/octet-stream",
    ),
  ).toBe("application/octet-stream");
  expect(
    await detectAttachmentMime("clipboard", unknown, "audio/webm;codecs=opus"),
  ).toBe("audio/webm");
  expect(
    await detectAttachmentMime("notes.txt", Buffer.from("Readable text")),
  ).toBe("text/plain");
  const zip = new JSZip();
  zip.file("notes.txt", "Generic ZIP file");
  expect(
    await detectAttachmentMime(
      "wrong.docx",
      await zip.generateAsync({ type: "nodebuffer" }),
      attachmentMimeTypes.docx,
    ),
  ).toBe("application/zip");
});

test("malformed ZIP and large ODF MIME entries do not hang or expand arbitrary bodies", async () => {
  expect(
    await detectAttachmentMime("bad.bin", Buffer.from("504b0304", "hex")),
  ).toBe("application/zip");
  const zip = new JSZip();
  zip.file("mimetype", "x".repeat(10000));
  expect(
    await detectAttachmentMime(
      "bad.bin",
      await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
    ),
  ).toBe("application/zip");
});
