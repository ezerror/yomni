import {
  diagnosticCode,
  diagnosticReason,
  diagnosticSyscall,
  type DiagnosticEvent,
} from "@yomni/contracts";
import { freemem, totalmem } from "node:os";
import { statfs } from "node:fs/promises";

export interface Resources {
  memoryFreeMB?: number;
  memoryTotalMB?: number;
  mainRssMB?: number;
  mainHeapMB?: number;
  storageFreeMB?: number;
  uptimeSec?: number;
  sampledAt?: number;
}

export type HostEvent = DiagnosticEvent & {
  boot?: string;
  trace?: string;
  provider?: string | undefined;
  contract?: string;
  method?: string;
  span?: number;
  parent?: number | undefined;
  resources?: Resources;
  component?: string | undefined;
  version?: string | undefined;
  processType?: string;
};
export type Entry = HostEvent & { time: number; source: string };

const identifier =
  /^(?!sk-|ghp-|github-pat-|xox[baprs]-|bearer-)[a-z][a-z0-9.-]{0,79}$/;
const name =
  /^(?!sk-|ghp-|github-pat-|xox[baprs]-|bearer-)[a-z][a-z0-9._-]{0,119}$/i;
const token = /^[0-9a-f]{16}$/;
const version =
  /^\d{1,6}(?:\.\d{1,6}){1,3}(?:-(?:dev|beta|alpha|rc)(?:[.-]?\d+)?)?$/;
const component =
  /^(?:application|plugin|window|browser|renderer|main|preload|worker|other)$/;
const processType =
  /^(?:GPU|Utility|Zygote|Sandbox helper|Pepper Plugin|Pepper Plugin Broker|Renderer|Other)$/;
const allowed = (s: unknown, pattern: RegExp) =>
  typeof s === "string" && pattern.test(s);
const integer = (n: unknown, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max;

export function snapshot(now: number): Resources {
  try {
    const memory = process.memoryUsage();
    return {
      sampledAt: now,
      uptimeSec: Math.floor(process.uptime()),
      memoryFreeMB: Math.floor(freemem() / 1048576),
      memoryTotalMB: Math.floor(totalmem() / 1048576),
      mainRssMB: Math.round(memory.rss / 1048576),
      mainHeapMB: Math.round(memory.heapUsed / 1048576),
    };
  } catch {
    return { sampledAt: now };
  }
}

export async function resources(root: string, now: number): Promise<Resources> {
  const state = snapshot(now);
  try {
    const info = await statfs(root);
    state.storageFreeMB = Math.floor((info.bavail * info.bsize) / 1048576);
  } catch {
    /* A failed drive must not block export. */
  }
  return state;
}

/** Apply exactly the same field and value policy to new events and old JSONL. */
export function project(time: number, source: string, event: HostEvent): Entry {
  const row: Entry = {
    time,
    source: allowed(source, name) ? source : "plugin",
    operation: allowed(event.operation, identifier)
      ? event.operation
      : "unknown",
    level:
      event.level === "error" || event.level === "warn" ? event.level : "info",
  };
  if (event.code) row.code = diagnosticCode(event.code);
  if (Array.isArray(event.causes))
    row.causes = event.causes.slice(0, 4).map(diagnosticCode);
  if (Array.isArray(event.frames))
    row.frames = event.frames
      .slice(0, 5)
      .filter((x) => allowed(x, /^\d{1,8}:\d{1,8}$/));
  if (integer(event.attempt, 0, 100)) row.attempt = event.attempt;
  if (integer(event.durationMs)) row.durationMs = event.durationMs;
  if (integer(event.status, 100, 599)) row.status = event.status;
  if (event.reason) row.reason = diagnosticReason(event.reason);
  if (event.syscall) row.syscall = diagnosticSyscall(event.syscall);
  for (const key of ["boot", "trace"] as const)
    if (event[key] && allowed(event[key], token)) row[key] = event[key]!;
  for (const key of ["provider", "contract", "method"] as const)
    if (event[key] && allowed(event[key], name)) row[key] = event[key]!;
  for (const key of ["span", "parent"] as const)
    if (integer(event[key], 1)) row[key] = event[key]!;
  if (allowed(event.component, component)) row.component = event.component;
  if (allowed(event.version, version)) row.version = event.version;
  if (allowed(event.processType, processType))
    row.processType = event.processType!;
  if (integer(event.rpcCode, -2147483648, 2147483647))
    row.rpcCode = event.rpcCode!;
  if (integer(event.exitCode, -2147483648, 4294967295))
    row.exitCode = event.exitCode!;
  if (event.resources) {
    const safe: Resources = {};
    for (const key of [
      "memoryFreeMB",
      "memoryTotalMB",
      "mainRssMB",
      "mainHeapMB",
      "storageFreeMB",
      "uptimeSec",
      "sampledAt",
    ] as const)
      if (integer(event.resources[key])) safe[key] = event.resources[key]!;
    row.resources = safe;
  }
  return row;
}

export interface DiagnosticInventory {
  plugins: readonly {
    manifest: { id: string; version: string };
    effectiveEnabled: boolean;
    enabled: boolean;
    pendingGrant: boolean;
    error?: string;
    issues: readonly string[];
  }[];
  processes: readonly { type: string; memory: { workingSetSize: number } }[];
}

export function diagnosticInventory(read?: () => DiagnosticInventory) {
  if (!read) return undefined;
  try {
    const { plugins, processes } = read();
    const totals = new Map<string, { count: number; workingSetMB: number }>();
    for (const item of processes) {
      const type =
        item.type === "Browser" || allowed(item.type, processType)
          ? item.type
          : "Other";
      const group = totals.get(type) ?? { count: 0, workingSetMB: 0 };
      group.count++;
      if (integer(item.memory?.workingSetSize))
        group.workingSetMB += Math.round(item.memory.workingSetSize / 1024);
      totals.set(type, group);
    }
    return {
      processes: Object.fromEntries(totals),
      pluginCount: plugins.length,
      plugins: plugins
        .filter((p) => p.enabled || p.error || p.issues.length)
        .slice(0, 1000)
        .map((p) => ({
          id: allowed(p.manifest.id, name) ? p.manifest.id : "plugin",
          version: allowed(p.manifest.version, version)
            ? p.manifest.version
            : undefined,
          enabled: p.enabled === true,
          active: p.effectiveEnabled === true,
          pendingGrant: p.pendingGrant === true,
          issues: p.issues.length,
          error: !!p.error,
        })),
    };
  } catch {
    return { unavailable: true };
  }
}

/** Bounded triage view. Original events remain in the hourly files. */
export class DiagnosticReport {
  private readonly groups = new Map<
    string,
    { first: number; last: number; count: number; example: Entry }
  >();
  private readonly recent: Entry[] = [];
  private readonly failures: Entry[] = [];
  private omittedGroups = 0;
  private errors = 0;
  private warnings = 0;
  add(row: Entry) {
    this.recent.push(row);
    if (this.recent.length > 200) this.recent.shift();
    if (row.level === "info") return;
    if (row.level === "error") this.errors++;
    else this.warnings++;
    this.failures.push(row);
    if (this.failures.length > 100) this.failures.shift();
    const key = JSON.stringify([
      row.source,
      row.operation,
      row.provider,
      row.contract,
      row.method,
      row.code,
      row.causes,
      row.reason,
      row.syscall,
      row.status,
      row.rpcCode,
      row.exitCode,
      row.frames?.[0],
    ]);
    const group = this.groups.get(key);
    if (group) {
      group.count++;
      group.last = Math.max(group.last, row.time);
      group.first = Math.min(group.first, row.time);
      if (row.time === group.last) group.example = row;
    } else if (this.groups.size < 500) {
      this.groups.set(key, {
        first: row.time,
        last: row.time,
        count: 1,
        example: row,
      });
    } else this.omittedGroups++;
  }
  build() {
    return {
      format: 1,
      errors: this.errors,
      warnings: this.warnings,
      ungroupedEvents: this.omittedGroups,
      groups: [...this.groups.values()].sort((a, b) => b.last - a.last),
      timeline: [...new Set([...this.failures, ...this.recent])].sort(
        (a, b) => a.time - b.time,
      ),
    };
  }
}
