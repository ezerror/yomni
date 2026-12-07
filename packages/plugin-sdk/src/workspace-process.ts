import * as local from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { isRemotePath, remotePath, workspaceUri } from "./workspace-path";
import { remoteTransport } from "./workspace-transport";
export { sanitizeCommandDiagnostic } from "./process-diagnostic";

/** Local JavaScript process runner that supports an interactive terminal. */
export function consoleNodeExecutable():
  | {
      readonly executable: string;
      readonly env?: Readonly<Record<string, string | null>>;
    }
  | undefined {
  if (!process.versions.electron) return { executable: process.execPath };
  if (process.platform !== "win32")
    return {
      executable: process.execPath,
      env: { ELECTRON_RUN_AS_NODE: "1" },
    };
  // Windows ConPTY needs a console-subsystem executable. The desktop binds
  // its packaged or prepared development binary before plugins activate.
  const executable = process.env.YOMNI_CONSOLE_NODE;
  if (executable && isAbsolute(executable) && existsSync(executable))
    return { executable, env: { ELECTRON_RUN_AS_NODE: null } };
  return undefined;
}

export const spawn: typeof local.spawn = ((
  executable: string,
  argsOrOptions: string[] | local.SpawnOptions = [],
  suppliedOptions: local.SpawnOptions = {},
) => {
  const args = Array.isArray(argsOrOptions) ? argsOrOptions : [];
  const options = Array.isArray(argsOrOptions)
    ? suppliedOptions
    : argsOrOptions;
  const uri = isRemotePath(options.cwd) ? options.cwd : args.find(isRemotePath);
  if (!uri) return local.spawn(executable, args, options);
  const root = remotePath(uri);
  const mapped = args.map((arg) => {
    if (!isRemotePath(arg)) return arg;
    const target = remotePath(arg);
    if (target.profileId !== root.profileId)
      throw new Error("Command crosses SSH connections");
    return target.path;
  });
  return remoteTransport().spawn(executable, mapped, {
    ...options,
    cwd: isRemotePath(options.cwd)
      ? options.cwd
      : workspaceUri(root.profileId, root.path),
  });
}) as typeof local.spawn;

function remoteExec(
  executable: string,
  args: string[],
  options: local.ExecFileOptions,
  callback: Function,
) {
  const child = spawn(executable, args, {
    ...options,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdout: Buffer[] = [],
    stderr: Buffer[] = [];
  let size = 0,
    failure: Error | undefined;
  const collect = (target: Buffer[]) => (chunk: Buffer) => {
    size += chunk.length;
    if (size > (options.maxBuffer ?? 1024 * 1024)) {
      failure = new Error("Remote command output exceeds maxBuffer");
      child.kill();
    } else target.push(chunk);
  };
  child.stdout?.on("data", collect(stdout));
  child.stderr?.on("data", collect(stderr));
  let settled = false;
  const finish = (error?: Error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    const output = (chunks: Buffer[]) =>
      options.encoding === "buffer" || options.encoding === null
        ? Buffer.concat(chunks)
        : Buffer.concat(chunks).toString(
            (options.encoding ?? "utf8") as BufferEncoding,
          );
    callback(error, output(stdout), output(stderr));
  };
  const timer = options.timeout
    ? setTimeout(() => {
        failure = new Error(
          "Remote command timed out; process termination is unconfirmed",
        );
        child.kill();
      }, options.timeout)
    : undefined;
  child.once("error", finish);
  child.once("close", (code: number | null) =>
    finish(
      failure ??
        (code === 0
          ? undefined
          : Object.assign(new Error(`Remote command exited with ${code}`), {
              code,
            })),
    ),
  );
  return child;
}
export const execFile: typeof local.execFile = ((...values: unknown[]) => {
  const executable = values[0] as string;
  const args = (Array.isArray(values[1]) ? values[1] : []) as string[];
  const options = (values.find(
    (value) => value && typeof value === "object" && !Array.isArray(value),
  ) ?? {}) as local.ExecFileOptions;
  const callback = (values.find((value) => typeof value === "function") ??
    (() => {})) as Function;
  if (!isRemotePath(options?.cwd) && !args?.some(isRemotePath))
    return (local.execFile as Function)(...values);
  return remoteExec(executable, args, options, callback);
}) as typeof local.execFile;
Object.defineProperty(execFile, promisify.custom, {
  value: (
    executable: string,
    args: string[] = [],
    options: local.ExecFileOptions = {},
  ) => {
    if (!isRemotePath(options?.cwd) && !args.some(isRemotePath))
      return promisify(local.execFile)(executable, args, options);
    return new Promise((resolve, reject) =>
      remoteExec(
        executable,
        args,
        options,
        (error: Error | undefined, stdout: unknown, stderr: unknown) =>
          error
            ? reject(Object.assign(error, { stdout, stderr }))
            : resolve({ stdout, stderr }),
      ),
    );
  },
});
export function isRemoteProcess(child: local.ChildProcess): boolean {
  return Reflect.get(child, "yomniRemote") === true;
}
export {
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
