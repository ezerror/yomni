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
import { createHmac, randomBytes } from "node:crypto";
import {
  diagnosticError,
  DIAGNOSTICS_CONTRACT,
  type DiagnosticRange,
  type DiagnosticSummary,
} from "@yomni/contracts";
import type { RuntimeObservation } from "@yomni/plugin-host";
import {
  DiagnosticReport,
  diagnosticInventory,
  project,
  resources,
  snapshot,
  type DiagnosticInventory,
  type Entry,
  type HostEvent,
} from "./diagnostic-entry";

const hour = 3600000;
const segment = /^diagnostics-(\d{13})-(\d{5})\.jsonl$/;
const defaults = {
  maxBytes: 100 * 1024 * 1024,
  chunkBytes: 2 * 1024 * 1024,
  days: 7,
};
type File = { name: string; bytes: number; start: number };

export class DiagnosticLog {
  private readonly boot = randomBytes(8).toString("hex");
  private readonly salt = randomBytes(32);
  private readonly fallback: Entry[] = [];
  private lastWriteFailure: Entry | undefined;
  private logFailure(operation: string, error: unknown) {
    return project(this.now(), "desktop", {
      boot: this.boot,
      operation,
      level: "error",
      ...diagnosticError(error),
    });
  }
  private readonly preceding: Entry[] = [];
  private sample?: { time: number; value: ReturnType<typeof resources> };
  private trace(sessionId?: string) {
    return sessionId
      ? {
          trace: createHmac("sha256", this.salt)
            .update(sessionId)
            .digest("hex")
            .slice(0, 16),
        }
      : {};
  }

  runtime(event: RuntimeObservation, version?: string) {
    if (event.kind === "plugin") {
      void this.record(event.owner, {
        operation: "plugin." + event.stage,
        level: "error",
        provider: event.provider,
        version,
        ...diagnosticError(event.error),
      });
      return;
    }
    if (event.contract === DIAGNOSTICS_CONTRACT.contract) return;
    const failed = "error" in event;
    const row: HostEvent = {
      operation: "service." + event.kind,
      level: failed ? "error" : "info",
      contract: event.contract,
      method: event.method,
      provider: event.provider,
      span: event.span,
      parent: event.parent,
      durationMs: event.durationMs,
      version,
      ...this.trace(event.sessionId),
      ...(failed ? diagnosticError(event.error) : {}),
    };
    if (
      row.code === "AbortError" ||
      row.code === "CANCELLED" ||
      row.code === "ABORT_ERR"
    )
      return;
    if (!failed && !this.verbose) {
      // A small in-memory trail, shared across calls and purged on clear.
      this.preceding.push(
        project(this.now(), event.owner, { ...row, boot: this.boot }),
      );
      if (this.preceding.length > 128) this.preceding.shift();
      return;
    }
    void this.record(event.owner, row);
  }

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
  record(source: string, event: HostEvent, sessionId?: string): Promise<void> {
    const time = this.now();
    const row = project(time, source, {
      ...event,
      boot: this.boot,
      ...this.trace(sessionId),
    });
    if (row.level === "error" && this.preceding.length) {
      const selected = this.preceding
        .filter(
          (previous) =>
            time - previous.time < 30000 &&
            (row.trace
              ? previous.trace === row.trace
              : (row.parent !== undefined && previous.span === row.parent) ||
                (row.span !== undefined && previous.parent === row.span) ||
                (!previous.trace && previous.source === row.source)),
        )
        .slice(-6);
      for (const previous of selected) {
        this.preceding.splice(this.preceding.indexOf(previous), 1);
        void this.enqueue(previous);
      }
    }
    return this.enqueue(row);
  }

  private enqueue(row: Entry): Promise<void> {
    if (this.queued >= 1000) {
      this.dropped++;
      return Promise.resolve();
    }
    const time = row.time;
    let sample: ReturnType<typeof resources> | undefined;
    if (row.level === "error" || row.operation === "app.start") {
      if (!this.sample || time - this.sample.time >= 15000)
        this.sample = { time, value: resources(this.root, time) };
      sample = this.sample.value;
    }
    this.queued++;
    return this.serialize(async () => {
      if (sample) row.resources = await sample;
      const line = JSON.stringify(row) + "\n";
      const bytes = Buffer.byteLength(line);
      const start = Math.floor(time / hour) * hour;
      if (
        !this.active ||
        this.active.start !== start ||
        this.active.bytes + bytes > this.limits.chunkBytes ||
        this.total + bytes > this.limits.maxBytes
      ) {
        const files = await this.scan(bytes);
        // Recent context may arrive after the first write of the next hour.
        const last = files.reverse().find((file) => file.start === start);
        if (last) this.active = last;
        if (!last || last.bytes + bytes > this.limits.chunkBytes) {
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
      .catch((error: unknown) => {
        this.active = undefined;
        this.lastWriteFailure = this.logFailure("log.write", error);
        this.dropped++;
        if (this.fallback.length >= 100) this.fallback.shift();
        this.fallback.push(row);
      })
      .finally(() => {
        this.queued--;
      });
  }
  // A terminating process cannot wait for the normal asynchronous write queue.
  fatal(cause: unknown, origin?: string) {
    try {
      const time = this.now();
      const start = Math.floor(time / hour) * hour;
      const event = project(time, "desktop", {
        operation:
          origin === "unhandledRejection" ? "main.rejection" : "main.uncaught",
        level: "error",
        boot: this.boot,
        ...diagnosticError(cause),
        resources: snapshot(time),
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
  failure(source: string, operation: string, cause: unknown, sessionId?: string) {
    return this.record(source, {
      operation,
      level: "error",
      ...diagnosticError(cause),
    }, sessionId);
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
    // Export must remain available even when the log volume is unavailable.
    return this.serialize(async () =>
      this.info((await this.scan().catch(() => [])).length),
    );
  }
  clear() {
    return this.serialize(async () => {
      this.fallback.length = 0;
      this.lastWriteFailure = undefined;
      this.preceding.length = 0;
      const files = await this.scan();
      this.active = undefined;
      for (const file of files) await unlink(join(this.root, file.name));
      this.total = 0;
      this.dropped = 0;
    });
  }
  archive(hours: DiagnosticRange, inventory?: () => DiagnosticInventory) {
    return this.serialize(async () => {
      let scanFailure: Entry | undefined;
      let readFailure: Entry | undefined;
      const files = await this.scan().catch((error: unknown) => {
        scanFailure = this.logFailure("log.scan", error);
        return [];
      });
      const report = new DiagnosticReport();
      const until = this.now(),
        since = until - hours * hour;
      const zip = new JSZip();
      let count = 0,
        skipped = 0;
      for (const file of files) {
        if (file.start + hour <= since) continue;
        const lines: string[] = [];
        const raw = await readFile(join(this.root, file.name), "utf8").catch(
          (error: unknown) => {
            readFailure = this.logFailure("log.read", error);
            skipped++;
            return "";
          },
        );
        for (const line of raw.split("\n")) {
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
            const safe = project(row.time, row.source, row);
            lines.push(JSON.stringify(safe));
            report.add(safe);
          } catch {
            skipped++;
          }
        }
        if (lines.length) zip.file(file.name, lines.join("\n") + "\n");
        count += lines.length;
      }
      const recovered = this.fallback.filter(
        (row) => row.time >= since && row.time <= until,
      );
      if (recovered.length) {
        zip.file(
          "memory.jsonl",
          recovered
            .map((row) => {
              const safe = project(row.time, row.source, row);
              report.add(safe);
              return JSON.stringify(safe);
            })
            .join("\n") + "\n",
        );
        count += recovered.length;
      }
      zip.file("report.json", JSON.stringify(report.build(), null, 2));
      zip.file(
        "system.json",
        JSON.stringify(
          {
            ...this.info(files.length),
            since,
            until,
            count,
            skipped,
            scanFailed: !!scanFailure,
            logFailures: [
              this.lastWriteFailure && this.lastWriteFailure.time >= since
                ? this.lastWriteFailure
                : undefined,
              scanFailure,
              readFailure,
            ].filter(Boolean),
            memoryEvents: recovered.length,
            resources: await resources(this.root, until),
            atExport: diagnosticInventory(inventory),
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
