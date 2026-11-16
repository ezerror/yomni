import { AsyncLocalStorage } from "node:async_hooks";
import type { PluginCommandExecution } from "@yomni/contracts";
import { relative, isAbsolute, resolve } from "@yomni/plugin-sdk/workspace-path";

const binding = new AsyncLocalStorage<PluginCommandExecution["command"]>();
export function withFileCommands<T>(
  commands: PluginCommandExecution["command"],
  run: () => Promise<T>,
): Promise<T> {
  return binding.run(commands, run);
}
export function fileCommand<T = any>(
  id: "yomni.fs.read" | "yomni.fs.write",
  input: Record<string, unknown>,
): Promise<T> {
  const commands = binding.getStore();
  if (!commands)
    throw new Error("File operation requires a bound host command client");
  return commands.execute(id, input) as Promise<T>;
}
function info(value: any) {
  return {
    ...value,
    isFile: () => value.file,
    isDirectory: () => value.directory,
    isSymbolicLink: () => value.symlink,
  };
}
export const stat = async (path: string) =>
  info(await fileCommand("yomni.fs.read", { operation: "stat", path }));
export const realpath = (path: string): Promise<string> =>
  fileCommand("yomni.fs.read", { operation: "realpath", path });
export async function opendir(path: string) {
  const entries = await fileCommand("yomni.fs.read", {
    operation: "list",
    path,
    maxEntries: 50000,
  });
  return (async function* () {
    for (const entry of entries) yield info(entry);
  })();
}
/** Read-only facade: each chunk uses the host's authorization and identity checks. */
export async function open(path: string, flags: "r") {
  if (flags !== "r") throw new Error("Use fs.write commit for mutations");
  const initial = await stat(path);
  if (!initial.isFile()) throw new Error("Expected a regular file");
  const identity = (s: typeof initial) =>
    `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
  let closed = false;
  const check = () => {
    if (closed) throw new Error("File reader closed");
  };
  return {
    async stat() {
      check();
      const current = await stat(path);
      if (identity(current) !== identity(initial))
        throw new Error("File changed while reading");
      return current;
    },
    async read(
      buffer: Buffer,
      offset: number,
      length: number,
      position: number,
    ) {
      check();
      const result = await fileCommand("yomni.fs.read", {
        operation: "readChunk",
        path,
        offset: position,
        length: Math.min(length, 1048576),
        expectedIdentity: identity(initial),
      });
      const bytes = Buffer.from(result.content, "base64");
      bytes.copy(buffer, offset);
      return { bytesRead: bytes.length, buffer };
    },
    async close() {
      closed = true;
    },
  };
}
export async function readFile(path: string, encoding: "utf8") {
  const value = await fileCommand("yomni.fs.read", { path, encoding });
  return value.content as string;
}
export async function readTarget(root: string, path: string) {
  const requested = resolve(root, path);
  const lexical = relative(resolve(root), requested);
  if (
    isAbsolute(lexical) ||
    lexical === ".." ||
    lexical.startsWith("../") ||
    lexical.startsWith("..\\")
  )
    throw new Error("File reference outside project");
  const target = await realpath(requested);
  const actualRoot = await realpath(root);
  const rel = relative(actualRoot, target);
  if (
    isAbsolute(rel) ||
    rel === ".." ||
    rel.startsWith("../") ||
    rel.startsWith("..\\")
  )
    throw new Error("File reference outside project");
  return { target };
}
