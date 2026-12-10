import { win32 } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const execute = promisify(execFile);
const drivePath = /^[a-z]:[\\/]/i;
const wslShare = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)(?:[\\/]|$)/i;

export interface WslTerminalLocation {
  distribution?: string;
  user?: string;
  directory: string;
}

function wslExecutable() {
  return win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "wsl.exe");
}

function outputText(output: Buffer) {
  return output.toString(output.includes(0) ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
}

async function defaultDistribution(signal: AbortSignal) {
  try {
    const { stdout } = await execute(wslExecutable(), ["--list", "--verbose"], {
      encoding: "buffer", signal, timeout: 2500, windowsHide: true,
    });
    return /^\s*\*\s*(.*?)\s{2,}[^\r\n]+$/m.exec(outputText(stdout))?.[1]?.trim() || undefined;
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
}

export async function wslTerminalLaunch(
  executable: string,
  args: readonly string[],
  cwd: string,
  signal: AbortSignal,
) {
  if (!/^wsl(?:\.exe)?$/i.test(win32.basename(executable))) return;
  let distribution: string | undefined;
  let user: string | undefined;
  let directory = cwd;

  for (let index = 0; index < args.length; index++) {
    const [flag, assigned] = args[index]!.split(/=(.*)/s, 2);
    if (flag === "--system") return { args, location: { directory } };
    if (flag === "~") {
      directory = "~";
      break;
    }
    if (!flag?.startsWith("-") || flag === "--exec" || flag === "-e" || flag === "--") break;
    const value = assigned ?? args[index + 1];
    if (!value) return { args, location: { directory } };
    if (flag === "--distribution" || flag === "-d") distribution = value;
    else if (flag === "--user" || flag === "-u") user = value;
    else if (flag === "--cd") directory = value;
    else if (flag !== "--shell-type") return { args, location: { directory } };
    if (assigned === undefined) index++;
  }

  const selected = distribution ?? await defaultDistribution(signal);
  const location: WslTerminalLocation = { distribution: selected, user, directory };
  // Pin the selected distribution for the PTY and later link conversions.
  return { args: !distribution && selected ? ["--distribution", selected, ...args] : args, location };
}

export async function windowsPathForWslLink(
  path: string,
  reportedDirectory: string | undefined,
  location: WslTerminalLocation,
  signal: AbortSignal,
) {
  if (drivePath.test(path)) return win32.normalize(path);
  const distribution = location.distribution;
  if (!distribution) return;
  const share = wslShare.exec(path);
  if (share) return share[1]!.toLowerCase() === distribution.toLowerCase() ? win32.normalize(path) : undefined;

  const guestPath = path.replace(/^\/\/[^/]+(?=\/)/, "");
  if (guestPath.includes("\\") || /^[a-z][\w+.-]*:/i.test(guestPath)) return;
  const home = /^(?:\.\/)?~\/(.*)$/.exec(guestPath);
  const absolute = guestPath.startsWith("/");
  const reported = reportedDirectory && !/[\0\r\n]/.test(reportedDirectory) &&
    (drivePath.test(reportedDirectory) || /^\/(?!\/)/.test(reportedDirectory)) ? reportedDirectory : undefined;
  const directory = home ? "~" : absolute ? "/" : reported ?? location.directory;
  const file = absolute ? guestPath : `./${(home?.[1] ?? guestPath).replace(/^\.\//, "")}`;
  const args = [
    "--distribution", distribution,
    ...(location.user ? ["--user", location.user] : []),
    "--cd", directory, "--exec", "wslpath", "-a", "-w", file,
  ];
  const { stdout } = await execute(wslExecutable(), args, {
    encoding: "buffer", signal, timeout: 5000, windowsHide: true,
  });
  const resolved = outputText(stdout).replace(/\r?\n$/, "");
  if (/[\0\r\n]/.test(resolved)) return;
  if (drivePath.test(resolved) || wslShare.exec(resolved)?.[1]?.toLowerCase() === distribution.toLowerCase())
    return win32.normalize(resolved);
}
