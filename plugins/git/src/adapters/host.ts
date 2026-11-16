import { AsyncLocalStorage } from "node:async_hooks";
import type { PluginCommandExecution } from "@yomni/plugin-sdk";
type Commands = PluginCommandExecution["command"];
const scope = new AsyncLocalStorage<Commands>();
export function withCommands<T>(
  commands: Commands | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  if (!commands)
    throw new Error("Host command access unavailable; upgrade the host");
  return scope.run(commands, operation);
}
export function execute(id: string, input: unknown): Promise<any> {
  const commands = scope.getStore();
  if (!commands) throw new Error("Operation outside bound command scope");
  return commands.execute(id, input);
}
const info = (value: any) => ({
  ...value,
  isFile: () => value.file,
  isDirectory: () => value.directory,
  isSymbolicLink: () => value.symlink,
});
export const realpath = (path: string): Promise<string> =>
  execute("yomni.fs.read", { operation: "realpath", path });
export const readlink = (path: string): Promise<string> =>
  execute("yomni.fs.read", { operation: "readlink", path });
export const lstat = async (path: string) =>
  info(await execute("yomni.fs.read", { operation: "lstat", path }));
export async function readFile(path: string, encoding?: "utf8"): Promise<any> {
  const result = await execute("yomni.fs.read", {
    path,
    encoding: encoding ?? "base64",
  });
  return encoding ? result.content : Buffer.from(result.content, "base64");
}
export async function opendir(path: string) {
  const entries = (await execute("yomni.fs.read", {
    operation: "list",
    path,
  })) as any[];
  return {
    async *[Symbol.asyncIterator]() {
      for (const entry of entries) yield info(entry);
    },
  };
}
