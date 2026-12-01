import { execFile } from "node:child_process";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

export interface ProcessReading {
  readonly pid: number;
  readonly parentPid: number;
  readonly startedAt: number;
  readonly cpuSeconds?: number;
  readonly memoryBytes?: number;
}

export interface ProcessSample {
  readonly processes: readonly ProcessReading[];
  /** Monotonic clock used for calculating CPU use between samples. */
  readonly observedAt: number;
  readonly collectorPid?: number;
}

const windowsCommand = [
  "$ErrorActionPreference = 'Stop'",
  "Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,CreationDate,KernelModeTime,UserModeTime,WorkingSetSize | ForEach-Object {",
  "if ($null -ne $_.CreationDate) {",
  "[Console]::WriteLine((@($_.ProcessId,$_.ParentProcessId,([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(),$_.KernelModeTime,$_.UserModeTime,$_.WorkingSetSize) -join [char]9))",
  "}",
  "}",
].join("\n");

function nonNegative(value: string | undefined) {
  if (!value || !/^\d+(?:\.\d+)?$/.test(value)) return;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function windowsProcessRows(output: string): ProcessReading[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const [rawPid, rawParent, rawStarted, rawKernel, rawUser, rawMemory] =
      line.split("\t");
    const pid = nonNegative(rawPid);
    const parentPid = nonNegative(rawParent);
    const startedAt = nonNegative(rawStarted);
    if (!pid || parentPid === undefined || startedAt === undefined) return [];
    const kernel = nonNegative(rawKernel);
    const user = nonNegative(rawUser);
    const memoryBytes = nonNegative(rawMemory);
    return [
      {
        pid,
        parentPid,
        startedAt,
        ...(kernel !== undefined && user !== undefined
          ? { cpuSeconds: (kernel + user) / 1e7 }
          : {}),
        ...(memoryBytes === undefined ? {} : { memoryBytes }),
      },
    ];
  });
}

function cpuTime(value: string): number | undefined {
  if (!/^(?:\d+-)?(?:\d+:){1,2}\d+(?:\.\d+)?$/.test(value)) return;
  const [days, time] = value.includes("-") ? value.split("-") : ["0", value];
  return (
    Number(days) * 86_400 +
    time!.split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0)
  );
}

export function unixProcessRows(output: string): ProcessReading[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!match) return [];
    const [, pid, parentPid, rss, time, start] = match;
    const startedAt = Date.parse(start!);
    if (!Number(pid) || !Number.isFinite(startedAt)) return [];
    const cpuSeconds = cpuTime(time!);
    const kib = nonNegative(rss);
    return [
      {
        pid: Number(pid),
        parentPid: Number(parentPid),
        startedAt,
        ...(cpuSeconds === undefined ? {} : { cpuSeconds }),
        ...(kib === undefined ? {} : { memoryBytes: kib * 1024 }),
      },
    ];
  });
}

/** Gather only the counters and relationships needed to identify owned process trees. */
export async function sampleNativeProcesses(
  signal: AbortSignal,
): Promise<ProcessSample> {
  signal.throwIfAborted();
  const windows = process.platform === "win32";
  const command = windows
    ? join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      )
    : "/bin/ps";
  const args = windows
    ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsCommand]
    : [
        "-A",
        "-o",
        "pid=",
        "-o",
        "ppid=",
        "-o",
        "rss=",
        "-o",
        "time=",
        "-o",
        "lstart=",
      ];
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        signal,
        windowsHide: true,
        timeout: 4_000,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, LC_ALL: "C" },
      },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve({
          processes: windows
            ? windowsProcessRows(stdout)
            : unixProcessRows(stdout),
          observedAt: performance.now(),
          ...(child.pid ? { collectorPid: child.pid } : {}),
        });
      },
    );
  });
}
