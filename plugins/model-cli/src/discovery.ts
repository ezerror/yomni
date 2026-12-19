import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import type {
  CliInstallation,
  ConnectionAdapterDescriptor,
} from "@yomni/contracts";
import { cliCommandError, resolveLaunch, launchCandidates } from "./transport/launch";
import type { ToolchainIndex } from "./transport/toolchain-dirs";
import { probeCli } from "./transport/probe";

const exec = promisify(execFile);

export async function discoveryEnvironment(env = process.env) {
  if (process.platform !== "win32" && !env.npm_lifecycle_event) return env;
  const values = new Map(
    Object.entries(env).map(([key, value]) => [key.toLowerCase(), value]),
  );
  let inheritedPath = values.get("path");
  if (inheritedPath && env.npm_lifecycle_event) {
    // npm run adds dependency launchers, including test fixtures, to PATH.
    inheritedPath = inheritedPath.split(delimiter)
      .filter((directory) => !/(?:^|[\\/])node_modules[\\/]\.bin[\\/]*$/i.test(directory))
      .join(delimiter);
  }
  // A Windows GUI process can retain a stale PATH after an installer updates it.
  const reg = join(env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
  const paths = process.platform === "win32" ? await Promise.all(
    [
      "HKCU\\Environment",
      "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
    ].map(async (key) => {
      try {
        const { stdout } = await exec(reg, ["query", key, "/v", "Path"], {
          windowsHide: true,
          timeout: 2_000,
          env,
        });
        const value = stdout.match(
          /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/im,
        )?.[1];
        return value?.trim().replace(/%([^%]+)%/g, (token, name: string) =>
          values.get(name.toLowerCase()) ?? token,
        );
      } catch {
        return undefined;
      }
    }),
  ) : [];
  const result = { ...env };
  for (const key of Object.keys(result))
    if (key.toLowerCase() === "path") delete result[key];
  result.PATH = [inheritedPath, ...paths].filter(Boolean).join(delimiter);
  return result;
}

export function findCli(
  adapterId: string,
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  index?: ToolchainIndex,
): CliInstallation {
  const preferWindowsCodexBundle =
    process.platform === "win32" && adapterId === "codex" && /^codex(?:\.exe)?$/i.test(command);
  let fallback: CliInstallation | undefined;
  let found = false;
  if (command) {
    for (const candidate of launchCandidates(command, env, index)) {
      found = true;
      try {
        const launch = resolveLaunch(candidate, env);
        const installation = { adapterId, executable: launch.wrapper ?? launch.args[0] ?? launch.executable };
        if (!preferWindowsCodexBundle) return installation;
        const folder = dirname(installation.executable);
        // Keep setup and command execution in the same Codex distribution.
        if (
          !launch.args.length &&
          existsSync(join(folder, "codex-windows-sandbox-setup.exe")) &&
          existsSync(join(folder, "codex-command-runner.exe"))
        ) return installation;
        fallback ??= installation;
      } catch {
        // Another candidate may have a supported launcher.
      }
    }
  }
  if (fallback) return fallback;
  const error = cliCommandError(command, found);
  return { adapterId, error: error.message, launchIssue: error.code };
}

/** Version reporting is optional. A failed probe does not make the binary disappear. */
export async function withCliVersion(
  installation: CliInstallation,
  env: NodeJS.ProcessEnv,
): Promise<CliInstallation> {
  if (!installation.executable || installation.version) return installation;
  try {
    const result = await probeCli(installation.executable, ["--version"], env);
    const version = result.stdout.trim().split(/\r?\n/)[0]?.slice(0, 200);
    if (result.code === 0 && version) return { ...installation, version };
  } catch {
    // Some ACP executables only support starting the protocol.
  }
  return installation;
}

export function discoverClis(
  descriptors: readonly ConnectionAdapterDescriptor[],
  env: NodeJS.ProcessEnv = process.env,
  index?: ToolchainIndex,
): CliInstallation[] {
  return descriptors
    .filter((item) => item.executable)
    .map((item) => findCli(item.id, item.executable, env, index));
}
