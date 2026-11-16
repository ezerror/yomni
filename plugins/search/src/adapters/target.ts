import { isAbsolute, join, relative } from "@yomni/plugin-sdk/workspace-path";
import type { PluginCommandExecution } from "@yomni/plugin-sdk";
export async function readTarget(
  workspace: string,
  path: string,
  commands: PluginCommandExecution["command"],
) {
  if (!path || isAbsolute(path) || /[:\x00]/.test(path))
    throw new Error("Path is outside project");
  const parts = path.split(/[\\/]/).filter((part) => part && part !== ".");
  if (parts.some((part) => part === ".."))
    throw new Error("Path is outside project");
  const root = (await commands.execute("yomni.fs.read", {
    operation: "realpath",
    path: workspace,
  })) as string;
  let target = root;
  for (const part of parts) {
    target = join(target, part);
    const info = (await commands.execute("yomni.fs.read", {
      operation: "lstat",
      path: target,
    })) as { symlink: boolean };
    if (info.symlink) throw new Error("Symlink reads are not supported");
  }
  target = (await commands.execute("yomni.fs.read", {
    operation: "realpath",
    path: target,
  })) as string;
  const offset = relative(root, target);
  if (offset === ".." || /^\.\.[/\\]/.test(offset) || isAbsolute(offset))
    throw new Error("Path is outside project");
  return { root, target };
}
