import { AsyncLocalStorage } from "node:async_hooks";
import type { PluginCommandExecution } from "@yomni/plugin-sdk";

const scope = new AsyncLocalStorage<PluginCommandExecution>();
/** Per-call binding: concurrent projects never share a mutable current context. */
export function withFileCommands<T>(
  execution: PluginCommandExecution | undefined,
  task: () => Promise<T>,
): Promise<T> {
  if (!execution)
    throw new Error("Host file commands unavailable; upgrade the host");
  return scope.run(execution, task);
}
export function fileCommand(
  id:
    | "yomni.fs.read"
    | "yomni.fs.write"
    | "yomni.process.start"
    | "yomni.process.read"
    | "yomni.process.release",
  input: Record<string, unknown>,
): Promise<any> {
  const execution = scope.getStore();
  if (!execution) throw new Error("File operation outside bound command");
  execution.context.signal.throwIfAborted();
  return execution.command.execute(id, input);
}
export const realpath = (path: string): Promise<string> =>
  fileCommand("yomni.fs.read", { operation: "realpath", path });
const info = (value: any) => ({
  ...value,
  isFile: () => value.file,
  isDirectory: () => value.directory,
  isSymbolicLink: () => value.symlink,
});
export const stat = async (path: string) =>
  info(await fileCommand("yomni.fs.read", { operation: "stat", path }));
export const lstat = async (path: string) =>
  info(await fileCommand("yomni.fs.read", { operation: "lstat", path }));
export const readdir = async (
  path: string,
  _options: { withFileTypes: true },
) =>
  (await fileCommand("yomni.fs.read", { operation: "list", path })).map(info) as {
    name: string;
    size?: number;
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  }[];
export async function readFile(path: string, encoding?: "utf8"): Promise<any> {
  const result = await fileCommand("yomni.fs.read", {
    path,
    encoding: encoding ?? "base64",
  });
  return encoding ? result.content : Buffer.from(result.content, "base64");
}
export const mkdir = (path: string) =>
  fileCommand("yomni.fs.write", { operation: "mkdir", path });
export const writeFile = (
  path: string,
  content: string,
  _options: { flag: string },
) => {
  if (content !== "" || _options.flag !== "wx")
    throw new Error("Use versioned fs.write for saving");
  return fileCommand("yomni.fs.write", { operation: "create", path });
};
export const rename = (path: string, target: string) =>
  fileCommand("yomni.fs.write", { operation: "rename", path, target });
export const rm = (path: string, _options: unknown) =>
  fileCommand("yomni.fs.write", { operation: "remove", path });
export function remoteTransport() {
  return {
    async file(operation: string, args: any[]) {
      if (operation === "readVersion") {
        const result = await fileCommand("yomni.fs.read", {
          operation,
          path: args[0],
        });
        return {
          ...result,
          content:
            result.content === null
              ? null
              : Buffer.from(result.content, "base64"),
        };
      }
      if (operation === "writeVersion")
        return fileCommand("yomni.fs.write", {
          operation,
          path: args[0],
          content: args[1].content,
          expectedVersion: args[1].expectedVersion,
        });
      if (operation === "renameExclusive")
        return fileCommand("yomni.fs.write", {
          operation: "rename",
          path: args[0],
          target: args[1],
        });
      throw new Error("Unsupported file operation");
    },
  };
}
