import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  stat,
  unlink,
} from "node:fs/promises";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import type {
  DiagnosticEvent,
  DiagnosticRange,
  DiagnosticSummary,
} from "@yomni/contracts";

const hour = 3600000;
const segment = /^diagnostics-(\d{13})-(\d{5})\.jsonl$/;
const identifier =
  /^(?!sk-|ghp-|github-pat-|xox[baprs]-|bearer-)[a-z][a-z0-9.-]{0,79}$/;
const codes =
  /^(?:E(?:ACCES|PERM|IO|BUSY|XIST|NOENT|NOSPC|MFILE|CONNRESET|TIMEDOUT|PIPE)|ABORT_ERR|CLOSED|INVALID_STATE|STORAGE_FAILED|CONNECTION_FAILED|CONFLICT|NOT_FOUND|MODEL_UNAVAILABLE|ATTACHMENT_UNAVAILABLE|UNSUPPORTED_ATTACHMENT|VISION_UNAVAILABLE|MODEL_CONNECTION_(?:AUTH|BALANCE|MODEL|RATE_LIMIT|REQUEST|UNAVAILABLE)|CORRUPT|TIMEOUT|UNAVAILABLE|PERMISSION|METHOD|CANCELLED|NETWORK|AbortError|QuotaExceededError|TypeError|RangeError|SyntaxError|TimeoutError|ZodError|Error|RemoteHostError|DataCloneError|ServiceError)$/;
const defaults = {
  maxBytes: 100 * 1024 * 1024,
  chunkBytes: 2 * 1024 * 1024,
  days: 7,
};
type Entry = DiagnosticEvent & { time: number; source: string };
type File = { name: string; bytes: number; start: number };

/** Re-project on export too. Only fixed identifiers, numeric locations and known error codes cross the boundary. */
function project(time: number, source: string, event: DiagnosticEvent): Entry {
  return {
    time,
    source: identifier.test(source) ? source : "plugin",
    operation:
      typeof event.operation === "string" && identifier.test(event.operation)
        ? event.operation
        : "unknown",
    level:
      event.level === "error" || event.level === "warn" ? event.level : "info",
    ...(event.code
      ? {
          code:
            typeof event.code === "string" && codes.test(event.code)
              ? event.code
              : "Other",
        }
      : {}),
    ...(Number.isSafeInteger(event.attempt) ? { attempt: event.attempt } : {}),
    ...(Array.isArray(event.frames)
      ? {
          frames: event.frames
            .slice(0, 5)
            .filter(
              (x) => typeof x === "string" && /^\d{1,8}:\d{1,8}$/.test(x),
            ),
        }
      : {}),
  };
}

export class DiagnosticLog {
  private tail = Promise.resolve();
  private active: File | undefined;
  private total = 0;
  private queued = 0;
  private dropped = 0;
  verbose = false;
  constructor(
    readonly root: string,
    private readonly version: string,
    private readonly limits = defaults,
    private readonly now = Date.now,
  ) {}

  private serialize<T>(fn: () => Promise<T>) {
    const task = this.tail.then(fn);
    this.tail = task.then(
      () => {},
      () => {},
    );
    return task;
  }
  private async scan(reserve = 0) {
    await mkdir(this.root, { recursive: true });
    const files: File[] = [];
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      const match = segment.exec(entry.name);
      if (!entry.isFile() || !match) continue;
      const info = await stat(join(this.root, entry.name));
      files.push({
        name: entry.name,
        bytes: info.size,
        start: Number(match[1]),
      });
    }
    files.sort((a, b) => a.name.localeCompare(b.name));
    this.total = files.reduce((n, f) => n + f.bytes, 0);
    const oldest = this.now() - this.limits.days * 24 * hour;
    while (
      files.length &&
      (files[0]!.start < oldest || this.total + reserve > this.limits.maxBytes)
    ) {
      const file = files.shift()!;
      await unlink(join(this.root, file.name));
      this.total -= file.bytes;
    }
    this.active = files.at(-1);
    return files;
  }
  record(source: string, event: DiagnosticEvent): Promise<void> {
    if (this.queued >= 1000) {
      this.dropped++;
      return Promise.resolve();
    }
    const time = this.now();
    const line = JSON.stringify(project(time, source, event)) + "\n";
    const bytes = Buffer.byteLength(line);
    this.queued++;
    return this.serialize(async () => {
      const start = Math.floor(time / hour) * hour;
      if (
        !this.active ||
        this.active.start !== start ||
        this.active.bytes + bytes > this.limits.chunkBytes ||
        this.total + bytes > this.limits.maxBytes
      ) {
        const files = await this.scan(bytes);
        const last = files.at(-1);
        if (
          !last ||
          last.start !== start ||
          last.bytes + bytes > this.limits.chunkBytes
        ) {
          const index =
            last?.start === start ? Number(segment.exec(last.name)![2]) + 1 : 0;
          this.active = {
            name:
              "diagnostics-" +
              start +
              "-" +
              String(index).padStart(5, "0") +
              ".jsonl",
            start,
            bytes: 0,
          };
        }
      }
      const file = this.active!;
      await appendFile(join(this.root, file.name), line, { mode: 0o600 });
      file.bytes += bytes;
      this.total += bytes;
    })
      .catch(() => {
        this.active = undefined;
        this.dropped++;
      })
      .finally(() => {
        this.queued--;
      });
  }
  // A terminating process cannot wait for the normal asynchronous write queue.
  fatal(cause: unknown) {
    try {
      const time = this.now();
      const start = Math.floor(time / hour) * hour;
      const event = project(time, "desktop", {
        operation: "main.uncaught",
        level: "error",
        code: cause instanceof Error ? cause.name : "Error",
      });
      appendFileSync(
        join(this.root, "diagnostics-" + start + "-00000.jsonl"),
        JSON.stringify(event) + "\n",
        { mode: 0o600 },
      );
    } catch {
      // Never change the original exception or Electron's crash handling.
    }
  }
  failure(source: string, operation: string, cause: unknown) {
    const err = cause as {
      code?: string;
      name?: string;
      stack?: string;
    } | null;
    return this.record(source, {
      operation,
      level: "error",
      code: err?.code ?? err?.name ?? "Error",
      frames:
        typeof err?.stack === "string"
          ? err.stack
              .split("\n")
              .slice(1, 6)
              .flatMap((x) => x.match(/\d+:\d+(?=\)?\s*$)/)?.[0] ?? [])
          : [],
    });
  }
  private info(files: number): DiagnosticSummary {
    return {
      files,
      bytes: this.total,
      days: this.limits.days,
      maxBytes: this.limits.maxBytes,
      platform: process.platform,
      arch: process.arch,
      version: this.version,
      verbose: this.verbose,
      dropped: this.dropped,
    };
  }
  summary() {
    return this.serialize(async () => this.info((await this.scan()).length));
  }
  clear() {
    return this.serialize(async () => {
      const files = await this.scan();
      this.active = undefined;
      for (const file of files) await unlink(join(this.root, file.name));
      this.total = 0;
      this.dropped = 0;
    });
  }
  archive(hours: DiagnosticRange) {
    return this.serialize(async () => {
      const files = await this.scan();
      const until = this.now(),
        since = until - hours * hour;
      const zip = new JSZip();
      let count = 0,
        skipped = 0;
      for (const file of files) {
        if (file.start + hour <= since) continue;
        const lines: string[] = [];
        for (const line of (
          await readFile(join(this.root, file.name), "utf8")
        ).split("\n")) {
          if (!line) continue;
          try {
            const row = JSON.parse(line) as Entry;
            if (
              !Number.isSafeInteger(row.time) ||
              typeof row.source !== "string"
            ) {
              skipped++;
              continue;
            }
            if (row.time < since || row.time > until) continue;
            lines.push(JSON.stringify(project(row.time, row.source, row)));
          } catch {
            skipped++;
          }
        }
        if (lines.length) zip.file(file.name, lines.join("\n") + "\n");
        count += lines.length;
      }
      zip.file(
        "system.json",
        JSON.stringify(
          {
            ...this.info(files.length),
            since,
            until,
            count,
            skipped,
            electron: process.versions.electron,
            node: process.versions.node,
          },
          null,
          2,
        ),
      );
      return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    });
  }
}
