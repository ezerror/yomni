import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { WorkPowerSupply } from "./work-power";

const execute = promisify(execFile);
type ReadCommand = (
  command: string,
  args: string[],
  signal: AbortSignal,
) => Promise<string>;
const readCommand: ReadCommand = async (command, args, signal) =>
  (
    await execute(command, args, {
      signal,
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 16384,
      env: { ...process.env, LC_ALL: "C" },
    })
  ).stdout;

/** Electron's boolean battery query cannot distinguish external power from unknown. */
export async function readWorkPowerSupply(
  platform: NodeJS.Platform,
  systemRoot: string | undefined,
  signal: AbortSignal,
  read: ReadCommand = readCommand,
): Promise<WorkPowerSupply> {
  try {
    if (platform === "win32" && systemRoot) {
      const result = await read(
        join(
          systemRoot,
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        ),
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus.ToString()",
        ],
        signal,
      );
      if (result.trim() === "Online") return "ac";
      if (result.trim() === "Offline") return "battery";
    } else if (platform === "darwin") {
      const result = await read("/usr/bin/pmset", ["-g", "batt"], signal);
      if (/^Now drawing from 'AC Power'\r?$/m.test(result)) return "ac";
      if (/^Now drawing from 'Battery Power'\r?$/m.test(result))
        return "battery";
    }
  } catch {
    // Unsupported, timed-out and indeterminate power state all stay unknown.
  }
  return "unknown";
}
