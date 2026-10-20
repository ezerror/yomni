import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import * as fs from "@modera/plugin-sdk/workspace-fs";
import { extname } from "@modera/plugin-sdk/workspace-path";

const mimeTypes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jfif: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  ogv: "video/ogg",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  mkv: "video/x-matroska",
  mpg: "video/mpeg",
  mpeg: "video/mpeg",
  wmv: "video/x-ms-wmv",
  "3gp": "video/3gpp",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4a: "audio/mp4",
  weba: "audio/webm",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  aif: "audio/aiff",
  aiff: "audio/aiff",
  wma: "audio/x-ms-wma",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  xlsb: "application/vnd.ms-excel.sheet.binary.macroEnabled.12",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
};
export const fileVersion = (info: { mtimeMs: number; size: number }) =>
  `${info.mtimeMs}:${info.size}`;
export const MAX_FILE_CHUNK_BYTES = 1024 * 1024;

/** Read a bounded range through the same local/SSH file handle abstraction. */
export async function readFileChunk(
  path: string,
  offset: number,
  length: number,
  signal: AbortSignal,
  expectedVersion?: unknown,
  expectedIdentity?: unknown,
) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > MAX_FILE_CHUNK_BYTES
  )
    throw new Error("Invalid file range");
  signal.throwIfAborted();
  const handle = await fs.open(path, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Not a file");
    const identityOf = (s: typeof info) =>
      `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
    const identity = identityOf(info);
    if (expectedIdentity !== undefined && expectedIdentity !== identity)
      throw new Error("File identity changed between chunks");
    const version = fileVersion(info);
    if (expectedVersion !== undefined && expectedVersion !== version)
      throw new Error("File changed; reopen before reading more");
    const bytes = Buffer.alloc(
      Math.min(length, Math.max(0, info.size - offset)),
    );
    let total = 0;
    while (total < bytes.length) {
      signal.throwIfAborted();
      const result = await handle.read(
        bytes,
        total,
        bytes.length - total,
        offset + total,
      );
      if (!result.bytesRead) break;
      total += result.bytesRead;
    }
    signal.throwIfAborted();
    if (
      fileVersion(await handle.stat()) !== version ||
      identityOf(await handle.stat()) !== identity ||
      identityOf(await fs.stat(path)) !== identity
    )
      throw new Error("File changed during reading");
    const nextOffset = Math.min(offset + total, info.size);
    return {
      content: bytes.subarray(0, total).toString("base64"),
      identity,
      version,
      size: info.size,
      nextOffset,
      eof: nextOffset >= info.size,
    };
  } finally {
    await handle.close();
  }
}

interface Resource {
  path: string;
  mimeType: string;
  version: string;
  signal: AbortSignal;
  authorize(): Promise<string>;
  expires: number;
  pending: number;
  release(): void;
}

/** Opaque URLs expose only preauthorized passive media, never arbitrary filesystem paths. */
export class FilePreviewService {
  private server: Server | undefined;
  private starting: Promise<number> | undefined;
  private readonly resources = new Map<string, Resource>();
  private pending = 0;
  private closed = false;
  private sweep: ReturnType<typeof setInterval> | undefined;

  async create(
    path: string,
    signal: AbortSignal,
    authorize: () => Promise<string>,
  ) {
    if (this.closed) throw new Error("File preview service closed");
    signal.throwIfAborted();
    const mimeType = mimeTypes[extname(path).slice(1).toLowerCase()];
    if (!mimeType) throw new Error("File format has no media preview");
    const info = await fs.stat(path);
    if (!info.isFile()) throw new Error("Not a file");
    const port = await this.listen();
    if (this.closed) throw new Error("File preview service closed");
    signal.throwIfAborted();
    this.sweep ??= setInterval(() => {
      for (const resource of this.resources.values())
        if (resource.expires < Date.now()) resource.release();
    }, 60_000).unref();
    while (this.resources.size >= 128)
      this.resources.values().next().value!.release();
    const token = randomUUID();
    const resource: Resource = {
      path,
      mimeType,
      signal,
      authorize,
      version: fileVersion(info),
      expires: Date.now() + 30 * 60_000,
      pending: 0,
      release: () => {
        this.resources.delete(token);
        signal.removeEventListener("abort", resource.release);
      },
    };
    this.resources.set(token, resource);
    signal.addEventListener("abort", resource.release, { once: true });
    return {
      url: `http://127.0.0.1:${port}/${token}`,
      mimeType,
      size: info.size,
      version: resource.version,
    };
  }

  close() {
    this.closed = true;
    clearInterval(this.sweep);
    for (const resource of this.resources.values()) resource.release();
    this.server?.close();
    this.server?.closeAllConnections();
  }

  private listen(): Promise<number> {
    return (this.starting ??= new Promise((resolve, reject) => {
      const server = createServer((request, response) => {
        void this.serve(request, response).catch(() => response.destroy());
      });
      this.server = server;
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => {
        if (this.closed) {
          server.close();
          reject(new Error("File preview service closed"));
          return;
        }
        server.unref();
        resolve((server.address() as { port: number }).port);
      });
    }));
  }

  private async serve(
    request: import("node:http").IncomingMessage,
    response: import("node:http").ServerResponse,
  ) {
    // File/opaque host origins use anonymous fetches. Keep CORS headers on error
    // responses too so callers can distinguish an expired URL and reopen it.
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader(
      "Access-Control-Expose-Headers",
      "Accept-Ranges, Content-Range, Content-Length",
    );
    response.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    const resource = this.resources.get((request.url ?? "").slice(1));
    if (!resource || resource.signal.aborted || resource.expires < Date.now()) {
      response.writeHead(404).end();
      return;
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method ?? "")) {
      response.writeHead(405, { Allow: "GET, HEAD, OPTIONS" }).end();
      return;
    }
    if (resource.pending >= 4 || this.pending >= 32) {
      response.writeHead(429).end();
      return;
    }
    resource.pending++;
    this.pending++;
    const disconnected = new AbortController();
    const onClose = () => disconnected.abort();
    response.on("close", onClose);
    response.on("error", onClose);
    const cancel = () => response.destroy();
    resource.signal.addEventListener("abort", cancel, { once: true });
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      resource.signal.throwIfAborted();
      if ((await resource.authorize()) !== resource.path)
        throw new Error("File target changed");
      resource.signal.throwIfAborted();
      if (request.method === "OPTIONS") {
        response
          .writeHead(204, {
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers":
              "Range, If-Range, Accept, Content-Type",
            ...(request.headers["access-control-request-private-network"] ===
            "true"
              ? { "Access-Control-Allow-Private-Network": "true" }
              : {}),
          })
          .end();
        return;
      }
      handle = await fs.open(resource.path, "r");
      const info = await handle.stat();
      if (!info.isFile() || fileVersion(info) !== resource.version)
        throw new Error("File changed");
      let start = 0,
        end = info.size - 1;
      if (request.headers.range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
        if (!match || (!match[1] && !match[2])) {
          response
            .writeHead(416, { "Content-Range": `bytes */${info.size}` })
            .end();
          return;
        }
        start = match[1]
          ? Number(match[1])
          : Math.max(0, info.size - Number(match[2]));
        end = match[1] && match[2] ? Math.min(Number(match[2]), end) : end;
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 0 ||
          start > end ||
          start >= info.size
        ) {
          response
            .writeHead(416, { "Content-Range": `bytes */${info.size}` })
            .end();
          return;
        }
      }
      resource.expires = Date.now() + 30 * 60_000;
      response.writeHead(request.headers.range ? 206 : 200, {
        "Content-Type": resource.mimeType,
        "Content-Length": Math.max(0, end - start + 1),
        "Accept-Ranges": "bytes",
        ...(request.headers.range
          ? { "Content-Range": `bytes ${start}-${end}/${info.size}` }
          : {}),
        "Cache-Control": "no-store",
        "Content-Disposition": "attachment",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      });
      if (request.method === "HEAD") {
        response.end();
        return;
      }
      const buffer = Buffer.alloc(64 * 1024);
      while (start <= end && !response.destroyed) {
        resource.signal.throwIfAborted();
        const { bytesRead } = await handle.read(
          buffer,
          0,
          Math.min(buffer.length, end - start + 1),
          start,
        );
        if (!bytesRead) throw new Error("File truncated");
        start += bytesRead;
        if (!response.write(Buffer.from(buffer.subarray(0, bytesRead))))
          await once(response, "drain", { signal: disconnected.signal });
      }
      response.end();
    } catch {
      if (response.headersSent) response.destroy();
      else response.writeHead(403).end();
    } finally {
      await handle?.close().catch(() => {});
      resource.signal.removeEventListener("abort", cancel);
      response.removeListener("close", onClose);
      resource.pending--;
      this.pending--;
    }
  }
}
