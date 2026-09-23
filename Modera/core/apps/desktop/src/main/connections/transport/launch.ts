import { existsSync, readFileSync, statSync } from "node:fs";
import {
  delimiter,
  dirname,
  extname,
  isAbsolute,
  join,
  resolve,
} from "node:path";
import { homedir } from "node:os";
import { spawn } from "node:child_process";

function file(path: string) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
/** Resolve npm's Windows shims to their Node entrypoint; never concatenate shell commands. */
export function resolveLaunch(
  executable: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const pathValue =
    Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ??
    "";
  const directories = [
    ...pathValue.split(delimiter),
    join(homedir(), ".local", "bin"),
    join(homedir(), ".cargo", "bin"),
    ...(env.APPDATA ? [join(env.APPDATA, "npm")] : []),
  ];
  const extensions =
    process.platform === "win32" && !extname(executable)
      ? [".exe", ".cmd", ""]
      : [""];
  const bases =
    isAbsolute(executable) || /[/\\]/.test(executable)
      ? [resolve(executable)]
      : directories.filter(Boolean).map((dir) => join(dir, executable));
  const path = bases
    .flatMap((base) => extensions.map((ext) => base + ext))
    .find(file);
  if (!path) throw new Error(`CLI executable not found: ${executable}`);
  if (/\.(cmd|bat)$/i.test(path)) {
    const source = readFileSync(path, "utf8");
    const entry = source.match(
      /"%(?:dp0|~dp0)%?\\([^"\r\n]+\.(?:js|cjs|mjs))"/i,
    )?.[1];
    if (!entry)
      throw new Error(
        "Unsupported CLI wrapper; select the native executable or Node entrypoint",
      );
    const script = resolve(dirname(path), entry);
    if (!existsSync(script))
      throw new Error("CLI wrapper entrypoint is missing");
    const localNode = join(dirname(path), "node.exe");
    return {
      executable: file(localNode) ? localNode : process.execPath,
      args: [script],
      env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
    };
  }
  if (/\.(cjs|mjs|js)$/i.test(path))
    return {
      executable: process.execPath,
      args: [path],
      env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
    };
  return { executable: path, args: [] as string[], env };
}
export function spawnCli(
  executable: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) {
  const launch = resolveLaunch(executable, options.env);
  const child = spawn(launch.executable, [...launch.args, ...args], {
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: launch.env,
    ...(options.cwd ? { cwd: options.cwd } : {}),
  });
  child.stderr.resume();
  return child;
}
